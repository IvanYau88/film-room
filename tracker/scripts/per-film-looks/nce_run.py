import sys; sys.path.insert(0,'/tmp/claude-0/s/130447061082/scratchpad/looks')
from proj import *
import time
for film in sys.argv[1].split(','):
    rows = all_tracks(film); feat = {r['id']: r['look'] for r in rows}; s = samples(film)
    print(film, fmt('raw', evaluate(s, feat)))
    for k, tau, iters in [(64,1.0,200),(32,1.0,200),(64,0.5,400)]:
        t0=time.time(); W, L = infonce(rows, k=k, tau=tau, iters=iters)
        f2 = {i: W @ x for i, x in feat.items()}
        print('  ', fmt(f'nce k{k} tau{tau} it{iters}', evaluate(s, f2)), f'loss {L:.2f} {time.time()-t0:.0f}s', '| +whiten', fmt('', evaluate(s, f2, whiten_fit(f2)))[29:])
