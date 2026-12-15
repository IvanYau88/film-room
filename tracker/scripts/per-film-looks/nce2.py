import sys; sys.path.insert(0,'/tmp/claude-0/s/130447061082/scratchpad/looks')
from proj import *
# round 2: projection kept near identity (W = I + D, D shrunk), several seeds; does a small per-film tweak help?
def blend(W, a):
    X = W / np.linalg.norm(W) * np.sqrt(W.shape[1])
    return (1-a)*np.eye(64) + a*X
for film in sys.argv[1].split(','):
    rows = all_tracks(film); feat = {r['id']: r['look'] for r in rows}; s = samples(film)
    print(film, fmt('raw', evaluate(s, feat)))
    res={}
    for seed in range(3):
        W,_ = infonce(rows, k=64, tau=0.5, iters=400, seed=seed)
        for a in [0.1,0.25,0.5]:
            B = blend(W,a); f2={i:B@x for i,x in feat.items()}
            h,q,m = evaluate(s,f2); res.setdefault(a,[]).append((h,np.median(m)))
    for a,v in res.items(): print(f'   blend {a}: hits {[x[0] for x in v]} of {q}, margins {[round(x[1],3) for x in v]}')
