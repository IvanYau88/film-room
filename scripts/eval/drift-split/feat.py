"""Per-crop colour features that never saw a name: HSV histograms of upper/lower body with grass masked out."""
import numpy as np, io, sys, cv2
film = sys.argv[1]
z = np.load(f"/mnt/user-data/uploads/Film Room/reid-all/crops-{film}j.npz")
o = z["offsets"]; j = z["jpeg"]; n = len(o) - 1
HB, SB, VB = 8, 3, 3
def hist(hsv, mask):
    h = cv2.calcHist([hsv], [0, 1, 2], mask, [HB, SB, VB], [0, 180, 0, 256, 0, 256]).ravel()
    s = h.sum()
    return h / s if s > 0 else h
feats = np.zeros((n, 2 * HB * SB * VB + 4), np.float32)
for i in range(n):
    img = cv2.imdecode(j[o[i]:o[i + 1]], cv2.IMREAD_COLOR)  # 128x64 BGR
    hsv = cv2.cvtColor(img, cv2.COLOR_BGR2HSV)
    H, S, V = hsv[..., 0], hsv[..., 1], hsv[..., 2]
    grass = ((H >= 30) & (H <= 90) & (S > 50)).astype(np.uint8)
    keep = (1 - grass)
    # central columns only: the crop is the box grown 10% a side
    cm = np.zeros_like(keep); cm[:, 10:54] = 1; keep = keep * cm
    up = keep.copy(); up[:22] = 0; up[70:] = 0
    lo = keep.copy(); lo[:70] = 0; lo[110:] = 0
    hd = keep.copy(); hd[22:] = 0; hd[:4] = 0
    skin = ((H < 25) & (S > 40) & (S < 180) & (V > 60)).astype(np.uint8)
    dark = (V < 60).astype(np.uint8)
    f1 = hist(hsv, up * 255); f2 = hist(hsv, lo * 255)
    feats[i, :HB*SB*VB] = f1; feats[i, HB*SB*VB:2*HB*SB*VB] = f2
    feats[i, -4] = (skin * up).sum() / max(1, up.sum())
    feats[i, -3] = (skin * lo).sum() / max(1, lo.sum())
    feats[i, -2] = (dark * hd).sum() / max(1, hd.sum())
    feats[i, -1] = keep.sum() / keep.size
np.save(f"/tmp/claude-0/s/130447061082/scratchpad/split/col-{film}.npy", feats)
print(film, feats.shape)
