"""Per-film projections learned without names: positives = a track's own looks, negatives = tracks on screen together."""
import sys
sys.path.insert(0, "/tmp/claude-0/s/130447061082/scratchpad/looks")
from common import *


def pos_neg(rows, min_overlap=0.5):
    P = []
    for r in rows:
        if r["first"] is not None and r["last"] is not None:
            P.append(r["first"] - r["last"])
    P = np.array(P)
    pairs = copresent_pairs(rows, min_overlap)
    N = np.array([rows[i]["look"] - rows[j]["look"] for i, j in pairs])
    return P, N, pairs


def kissme(rows, shrink=0.3, mode="kissme", k=None):
    P, N, _ = pos_neg(rows)
    d = P.shape[1]
    def sh(C):
        tr = np.trace(C) / d
        return (1 - shrink) * C + shrink * tr * np.eye(d)
    Cs = sh(P.T @ P / len(P))
    Cd = sh(N.T @ N / len(N))
    if mode == "kissme":
        M = np.linalg.inv(Cs) - np.linalg.inv(Cd)
        w, v = np.linalg.eigh(M)
        w = np.maximum(w, 0)
        if k:
            idx = np.argsort(w)[::-1][:k]
            return (v[:, idx] * np.sqrt(w[idx])).T
        return (v * np.sqrt(w)).T
    if mode == "white_s":
        # whiten by the within-track spread alone (an unsupervised stand-in for the names' whitening)
        w, v = np.linalg.eigh(Cs)
        return v @ np.diag(1 / np.sqrt(w)) @ v.T
    if mode == "geig":
        # directions where co-present tracks differ most against how much a track differs from itself
        L = np.linalg.cholesky(Cs)
        Li = np.linalg.inv(L)
        w, v = np.linalg.eigh(Li @ Cd @ Li.T)
        U = Li.T @ v  # Cs-orthonormal generalized eigenvectors
        idx = np.argsort(w)[::-1][: (k or d)]
        return (U[:, idx] * np.sqrt(w[idx])).T


def infonce(rows, k=32, tau=1.0, iters=300, lr=0.05, max_neg=30, seed=0, l2=1e-3):
    """Linear NCA/InfoNCE: anchor = first look, positive = its last look, negatives = co-present tracks' looks."""
    rng = np.random.default_rng(seed)
    idx = [i for i, r in enumerate(rows) if r["first"] is not None and r["last"] is not None]
    pairs = copresent_pairs(rows)
    nb = {}
    for i, j in pairs:
        nb.setdefault(i, []).append(j); nb.setdefault(j, []).append(i)
    anchors = [i for i in idx if nb.get(i)]
    d = rows[0]["look"].shape[0]
    X = np.array([r["look"] for r in rows])
    scale = 1 / np.sqrt(np.mean(np.sum((X[:, None] - X[None, :50]) ** 2, -1)))
    W = np.eye(d)[:k] if k <= d else None
    W = W + 0.01 * rng.standard_normal(W.shape)
    W *= scale * 2
    # Adam
    m = np.zeros_like(W); v = np.zeros_like(W)
    for it in range(iters):
        C = np.zeros((d, d)); loss = 0
        batch = rng.choice(anchors, size=min(256, len(anchors)), replace=False)
        for i in batch:
            a = rows[i]["first"]
            negs = nb[i]
            if len(negs) > max_neg:
                negs = list(rng.choice(negs, max_neg, replace=False))
            # positive: own last look; also own pooled look, both directions
            D = np.vstack([a - rows[i]["last"], rows[i]["look"] - rows[i]["last"]] + [rows[i]["look"] - X[j] for j in negs])
            Z = D @ W.T
            s = -np.sum(Z * Z, 1) / tau
            lse = np.log(np.exp(s[1:] - s.max()).sum()) + s.max()
            # anchor 0 pair (first vs last) as the positive against the negatives
            logits = np.concatenate([[s[0]], s[2:]])
            mx = logits.max(); p = np.exp(logits - mx); p /= p.sum()
            loss += -np.log(p[0] + 1e-12)
            c = p.copy(); c[0] -= 1
            Dsel = np.vstack([D[0], D[2:]])
            # d(-log p0)/dW = sum_t c_t * ds_t/dW, ds/dW = -2/tau W D D^T
            C += (Dsel.T * c) @ Dsel * (-2 / tau)
        g = W @ C / len(batch) + l2 * W
        m = 0.9 * m + 0.1 * g; v = 0.999 * v + 0.001 * g * g
        W -= lr * scale * (m / (1 - 0.9 ** (it + 1))) / (np.sqrt(v / (1 - 0.999 ** (it + 1))) + 1e-8)
    return W, loss / len(batch)


if __name__ == "__main__":
    films = sys.argv[1].split(",")
    for film in films:
        rows = all_tracks(film); feat = {r["id"]: r["look"] for r in rows}
        s = samples(film)
        print(film)
        print("  ", fmt("raw", evaluate(s, feat)))
        print("  ", fmt("whiten (names)", evaluate(s, feat, whiten_fit(feat))))
        for mode, kw in [("kissme", {}), ("kissme", {"shrink": 0.6}), ("white_s", {}), ("geig", {}), ("geig", {"k": 16})]:
            W = kissme(rows, mode=mode, **kw)
            f2 = {i: W @ x for i, x in feat.items()}
            print("  ", fmt(f"{mode} {kw}", evaluate(s, f2)), "| +whiten", fmt("", evaluate(s, f2, whiten_fit(f2)))[29:])
