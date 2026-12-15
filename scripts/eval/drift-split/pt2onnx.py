"""Read a legacy torch .pt state dict without torch and write MobileNetV2 (deep-sort-realtime, MIT) as ONNX,
returning the last feature map so the caller can pool body stripes."""
import pickle, struct, collections, sys, numpy as np, onnx
from onnx import helper, numpy_helper, TensorProto
path, out = sys.argv[1], sys.argv[2]
DT = {"FloatStorage": np.float32, "LongStorage": np.int64}
class Stor:
    def __init__(s, kind, key, n): s.kind, s.key, s.n = kind, key, n
def rebuild(storage, offset, size, stride, *a):
    return ("T", storage, offset, tuple(size), tuple(stride))
class U(pickle.Unpickler):
    def find_class(self, mod, name):
        if name == "_rebuild_tensor_v2": return rebuild
        if mod == "torch" and name.endswith("Storage"): return name
        if mod == "collections" and name == "OrderedDict": return collections.OrderedDict
        raise pickle.UnpicklingError(f"{mod}.{name}")
    def persistent_load(self, pid):
        _, kind, key, loc, n = pid[:5]
        return Stor(kind, key, n)
f = open(path, "rb")
for _ in range(3): pickle.load(f)
sd = U(f).load()
keys = pickle.load(f)
raw = {}
for k in keys:
    n = struct.unpack("<q", f.read(8))[0]
    st = next(v[1] for v in sd.values() if isinstance(v, tuple) and v[1].key == k)
    dt = DT[st.kind]
    raw[k] = np.frombuffer(f.read(n * np.dtype(dt).itemsize), dt)
W = {}
for name, v in sd.items():
    _, st, off, size, stride = v
    a = raw[st.key]
    W[name] = np.lib.stride_tricks.as_strided(a[off:], size, [s * a.itemsize for s in stride]).copy() if size else a[off:off+1].copy()
print(len(W), list(W)[:6])
nodes, inits = [], []
cnt = [0]
def nm(p): cnt[0] += 1; return f"{p}{cnt[0]}"
def conv_bn(x, pre, stride, groups, relu):
    w = W[pre + "0.weight"] if pre + "0.weight" in W else None
    raise
def cbr(x, wkey, bnkey, stride, groups, relu):
    w = W[wkey]; g, b, m, v = (W[bnkey + s] for s in (".weight", ".bias", ".running_mean", ".running_var"))
    sc = g / np.sqrt(v + 1e-5)
    wf = (w * sc[:, None, None, None]).astype(np.float32); bf = (b - m * sc).astype(np.float32)
    wn, bn = nm("w"), nm("b")
    inits.extend([numpy_helper.from_array(wf, wn), numpy_helper.from_array(bf, bn)])
    k = w.shape[-1]; y = nm("c")
    nodes.append(helper.make_node("Conv", [x, wn, bn], [y], strides=[stride] * 2, pads=[k // 2] * 4, group=groups))
    if relu:
        z = nm("r"); nodes.append(helper.make_node("Clip", [y, "zero", "six"], [z])); return z
    return y
inits += [numpy_helper.from_array(np.array(0, np.float32), "zero"), numpy_helper.from_array(np.array(6, np.float32), "six")]
x = cbr("input", "features.0.0.weight", "features.0.1", 2, 1, True)
setting = [[1, 16, 1, 1], [6, 24, 2, 2], [6, 32, 3, 2], [6, 64, 4, 2], [6, 96, 3, 1], [6, 160, 3, 2], [6, 320, 1, 1]]
idx, inp = 1, 32
for t, c, n, s in setting:
    for i in range(n):
        stride = s if i == 0 else 1
        p = f"features.{idx}.conv."
        h = x
        if t == 1:
            h = cbr(h, p + "0.weight", p + "1", stride, inp * t, True)
            h = cbr(h, p + "3.weight", p + "4", 1, 1, False)
        else:
            h = cbr(h, p + "0.weight", p + "1", 1, 1, True)
            h = cbr(h, p + "3.weight", p + "4", stride, inp * t, True)
            h = cbr(h, p + "6.weight", p + "7", 1, 1, False)
        if stride == 1 and inp == c:
            y = nm("add"); nodes.append(helper.make_node("Add", [x, h], [y])); h = y
        x, inp, idx = h, c, idx + 1
x = cbr(x, f"features.{idx}.0.weight", f"features.{idx}.1", 1, 1, True)
nodes.append(helper.make_node("Identity", [x], ["fmap"]))
g = helper.make_graph(nodes, "mnv2", [helper.make_tensor_value_info("input", TensorProto.FLOAT, ["N", 3, "H", "W"])],
                      [helper.make_tensor_value_info("fmap", TensorProto.FLOAT, ["N", 1280, "h", "w"])], inits)
m = helper.make_model(g, opset_imports=[helper.make_opsetid("", 13)], ir_version=8); onnx.checker.check_model(m); onnx.save(m, out)
print("saved", out, "unused", set(W) - {k for k in W if k.startswith("features")})
