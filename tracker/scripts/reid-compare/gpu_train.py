"""Compare appearance models for Film Room on a GPU: the small CNN trained from scratch against pretrained
backbones fine-tuned on the same named crops.

Train: 11-11 shots before SPLIT plus all of 11-9. Test: 11-11 shots >= SPLIT, the naming situation: each
player's first named track in a shot ranked against every player's look from earlier shots (players named on
a co-visible track left out). Prints first / top-3 for each model, next to the tracker's colour look.

    python gpu_train.py crops-1111.npz naming-11-11.json crops-1109b.npz --split 13 --models small resnet50 clip
"""
import argparse, json, time
from collections import defaultdict

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F

dev = "cuda" if torch.cuda.is_available() else "cpu"
rng = np.random.default_rng(0)


def load(p):
    z = np.load(p, allow_pickle=False)
    d = {k: z[k] for k in z.files}
    if "jpeg" in d:  # packed by pack.py
        from pack import unpack
        d["images"] = unpack(z)
    return d


class Small(nn.Module):
    def __init__(self, n, dim=64):
        super().__init__()
        def block(i, o):
            return nn.Sequential(nn.Conv2d(i, o, 3, 2, 1, bias=False), nn.BatchNorm2d(o), nn.ReLU(True),
                                 nn.Conv2d(o, o, 3, 1, 1, bias=False), nn.BatchNorm2d(o), nn.ReLU(True))
        self.f = nn.Sequential(block(3, 32), block(32, 64), block(64, 128), block(128, 256))
        self.emb = nn.Linear(256, dim); self.bn = nn.BatchNorm1d(dim); self.cls = nn.Linear(dim, n, bias=False)
        self.size = (128, 64); self.mean = torch.tensor([0.45] * 3); self.std = torch.tensor([0.25] * 3)
    def embed(self, x):
        return self.bn(self.emb(self.f(x).mean((2, 3))))


class Backbone(nn.Module):
    """A pretrained trunk, a 256-d embedding with BN neck, a cosine classifier."""
    def __init__(self, kind, n, dim=256):
        super().__init__()
        self.kind = kind
        if kind == "resnet50":
            import torchvision
            m = torchvision.models.resnet50(weights=torchvision.models.ResNet50_Weights.IMAGENET1K_V2)
            m.layer4[0].conv2.stride = (1, 1); m.layer4[0].downsample[0].stride = (1, 1)  # last stride 1, as in re-ID
            m.fc = nn.Identity(); self.trunk = m; width = 2048
            self.size = (256, 128); self.mean = torch.tensor([0.485, 0.456, 0.406]); self.std = torch.tensor([0.229, 0.224, 0.225])
        elif kind == "clip":
            import open_clip
            m, _, _ = open_clip.create_model_and_transforms("ViT-B-16", pretrained="openai")
            self.trunk = m.visual; width = m.visual.output_dim
            self.size = (224, 112)
            self.mean = torch.tensor([0.4815, 0.4578, 0.4082]); self.std = torch.tensor([0.2686, 0.2613, 0.2758])
            # a 224x112 input: interpolate the position embedding to 14x7 patches
            pe = self.trunk.positional_embedding.data
            cls, grid = pe[:1], pe[1:]
            g = int(grid.shape[0] ** 0.5)
            grid = grid.reshape(1, g, g, -1).permute(0, 3, 1, 2)
            grid = F.interpolate(grid, size=(14, 7), mode="bicubic", align_corners=False).permute(0, 2, 3, 1).reshape(14 * 7, -1)
            self.trunk.positional_embedding = nn.Parameter(torch.cat([cls, grid]))
            self.trunk.grid_size = (14, 7)
            if hasattr(self.trunk, "image_size"):
                self.trunk.image_size = (224, 112)
        else:
            raise ValueError(kind)
        self.emb = nn.Linear(width, dim); self.bn = nn.BatchNorm1d(dim); self.cls = nn.Linear(dim, n, bias=False)
    def embed(self, x):
        return self.bn(self.emb(self.trunk(x).float()))


def prep(model, imgs, train):
    x = torch.from_numpy(imgs).to(dev).permute(0, 3, 1, 2).float() / 255
    if train:
        if rng.random() < 0.5:
            x = x.flip(3)
        b = x.shape[0]
        x = x * torch.empty(b, 1, 1, 1, device=dev).uniform_(0.8, 1.2) + torch.empty(b, 1, 1, 1, device=dev).uniform_(-0.1, 0.1)
        if rng.random() < 0.5:
            s = float(rng.uniform(0.35, 0.8))
            x = F.interpolate(F.interpolate(x, scale_factor=s, mode="bilinear"), size=(128, 64), mode="bilinear")
    x = F.interpolate(x, size=model.size, mode="bilinear", align_corners=False)
    return (x - model.mean.to(dev).view(1, 3, 1, 1)) / model.std.to(dev).view(1, 3, 1, 1)


def train(model, imgs, labels, epochs, lr, bs=64):
    model.to(dev).train()
    head = [p for n, p in model.named_parameters() if n.startswith(("emb", "bn", "cls"))]
    trunk = [p for n, p in model.named_parameters() if not n.startswith(("emb", "bn", "cls"))]
    opt = torch.optim.AdamW([{"params": trunk, "lr": lr}, {"params": head, "lr": lr * 10}], weight_decay=5e-4)
    steps = epochs * (len(imgs) // bs)
    sched = torch.optim.lr_scheduler.OneCycleLR(opt, max_lr=[lr, lr * 10], total_steps=steps, pct_start=0.1)
    y_all = torch.from_numpy(labels).long().to(dev)
    t0 = time.time()
    for ep in range(epochs):
        perm = rng.permutation(len(imgs)); tot = 0
        for i in range(0, len(imgs) - bs + 1, bs):
            idx = perm[i:i + bs]
            with torch.autocast(dev, dtype=torch.bfloat16, enabled=dev == "cuda"):
                e = model.embed(prep(model, imgs[idx], True))
                logits = F.linear(F.normalize(e.float()), F.normalize(model.cls.weight)) * 16
                loss = F.cross_entropy(logits, y_all[idx], label_smoothing=0.1)
            opt.zero_grad(); loss.backward(); opt.step(); sched.step(); tot += loss.item()
        print(f"  epoch {ep} loss {tot / (len(imgs) // bs):.3f} {time.time() - t0:.0f}s", flush=True)
    return model.eval()


@torch.no_grad()
def embed_all(model, imgs):
    out = []
    for i in range(0, len(imgs), 256):
        with torch.autocast(dev, dtype=torch.bfloat16, enabled=dev == "cuda"):
            x = prep(model, imgs[i:i + 256], False)
            e = model.embed(x).float() + model.embed(x.flip(3)).float()
        out.append(F.normalize(e).cpu())
    return torch.cat(out).numpy()


def evaluate(A, feats, split, export):
    ex = json.load(open(export)); tr = {t["trackId"]: t for t in ex["tracks"]}
    tp, ts = {}, {}
    for p, t, s in zip(A["player"], A["track"], A["shot"]):
        tp[int(t)] = int(p); ts[int(t)] = int(s)
    tracks = sorted(tp, key=lambda t: tr[t]["firstT"]); first = {}
    for t in tracks:
        first.setdefault((tp[t], ts[t]), t)
    n = top1 = top3 = 0
    for (p, s), q in first.items():
        if s < split or q not in feats:
            continue
        gal = defaultdict(list)
        for t in tracks:
            if ts[t] < s and t in feats:
                gal[tp[t]].append(feats[t])
        if p not in gal:
            continue
        qa, qb = tr[q]["firstT"], tr[q]["lastT"]
        busy = {tp[t] for t in tracks if t != q and ts[t] == s and tr[t]["firstT"] <= qb and qa <= tr[t]["lastT"]}
        c = [k for k in gal if k == p or k not in busy]
        d = {k: float(np.linalg.norm(feats[q] - np.mean(gal[k], 0))) for k in c}
        r = sorted(c, key=d.get).index(p); n += 1; top1 += r == 0; top3 += r < 3
    return f"{top1}/{n} first ({100 * top1 / max(n, 1):.0f}%), {top3}/{n} top 3 ({100 * top3 / max(n, 1):.0f}%)"


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("crops"); ap.add_argument("export"); ap.add_argument("extra")
    ap.add_argument("--split", type=int, default=13)
    ap.add_argument("--models", nargs="+", default=["small", "resnet50", "clip"])
    a = ap.parse_args()
    A = load(a.crops); B = load(a.extra)
    names = list(A["player_ids"])
    mask = A["shot"] < a.split
    imgs = np.concatenate([A["images"][mask], B["images"]])
    labs = list(A["player"][mask])
    for p in B["player_ids"][B["player"]]:
        if p not in names:
            names.append(p)
        labs.append(names.index(p))
    labs = np.array(labs)
    print("device", dev, "train crops", len(imgs), "players", len(names), flush=True)
    ex = json.load(open(a.export))
    look = {t["trackId"]: np.array(t["look"]) for t in ex["tracks"] if t.get("look")}
    print("colour look:", evaluate(A, look, a.split, a.export), flush=True)
    for kind in a.models:
        cfg = {"small": (10, 2e-3), "resnet50": (12, 3.5e-4), "clip": (12, 1e-5)}[kind]
        model = Small(len(names)) if kind == "small" else Backbone(kind, len(names))
        print(f"{kind}: training", flush=True)
        model = train(model, imgs, labs, *cfg)
        E = embed_all(model, A["images"])
        feats = {int(t): E[A["track"] == t].mean(0) for t in np.unique(A["track"])}
        print(f"{kind}:", evaluate(A, feats, a.split, a.export), flush=True)
        torch.save(model.state_dict(), f"reid-{kind}.pt")
