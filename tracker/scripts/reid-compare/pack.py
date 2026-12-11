"""crops .npz (raw images) <-> a smaller .npz with each crop as JPEG bytes (jpeg + offsets)."""
import io, sys
import numpy as np
from PIL import Image

def pack(src, dst):
    z = np.load(src); parts, offs = [], [0]
    for im in z["images"]:
        b = io.BytesIO(); Image.fromarray(im).save(b, "JPEG", quality=92); parts.append(b.getvalue()); offs.append(offs[-1] + len(parts[-1]))
    rest = {k: z[k] for k in z.files if k != "images"}
    np.savez(dst, jpeg=np.frombuffer(b"".join(parts), np.uint8), offsets=np.array(offs), **rest)

def unpack(z):
    j, o = z["jpeg"].tobytes(), z["offsets"]
    return np.stack([np.asarray(Image.open(io.BytesIO(j[o[i]:o[i + 1]])).convert("RGB")) for i in range(len(o) - 1)])

if __name__ == "__main__":
    pack(sys.argv[1], sys.argv[2])
