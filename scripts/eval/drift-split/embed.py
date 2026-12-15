"""ImageNet MobileNetV2 (never saw a name) on every crop: global, upper and lower-body pooled vectors, float16."""
import numpy as np, sys, cv2, onnxruntime as ort, time
film = sys.argv[1]; lim = int(sys.argv[2]) if len(sys.argv) > 2 else None
D = "/tmp/claude-0/s/130447061082/scratchpad/split"
so = ort.SessionOptions(); so.intra_op_num_threads = 2; so.inter_op_num_threads = 1
sess = ort.InferenceSession(f"{D}/models/mnv2.onnx", so, providers=["CPUExecutionProvider"])
z = np.load(f"/mnt/user-data/uploads/Film Room/reid-all/crops-{film}j.npz")
o = z["offsets"]; j = z["jpeg"]; n = len(o) - 1 if lim is None else lim
mean = np.array([0.485, 0.456, 0.406], np.float32); std = np.array([0.229, 0.224, 0.225], np.float32)
out = np.zeros((n, 3, 1280), np.float16); B = 64; t0 = time.time()
for s in range(0, n, B):
    ims = []
    for i in range(s, min(n, s + B)):
        im = cv2.imdecode(j[o[i]:o[i + 1]], cv2.IMREAD_COLOR)[..., ::-1]
        im = cv2.resize(im, (128, 256), interpolation=cv2.INTER_LINEAR).astype(np.float32) / 255
        ims.append(((im - mean) / std).transpose(2, 0, 1))
    fm = sess.run(None, {"input": np.stack(ims)})[0]  # N,1280,8,4
    out[s:s + len(ims), 0] = fm.mean((2, 3)); out[s:s + len(ims), 1] = fm[:, :, 1:4].mean((2, 3)); out[s:s + len(ims), 2] = fm[:, :, 4:7].mean((2, 3))
    if s % (B * 50) == 0: print(s, f"{time.time() - t0:.0f}s", flush=True)
np.save(f"{D}/mnv2-{film}.npy", out); print("done", film, n, f"{time.time() - t0:.0f}s")
