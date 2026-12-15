import sys; sys.path.insert(0,'/tmp/claude-0/s/130447061082/scratchpad/looks')
from common import *
for film in ['1111','1102','1021']:
    n,cuts,tracks=load(film)
    multi={}
    for l in n['labels']: multi.setdefault(l['trackId'],set()).add(l['playerId'])
    rows=all_tracks(film); feat={r['id']:r['look'] for r in rows}; s=samples(film)
    # rerun evaluate but record misses
    miss=[];hit=[]
    for shot in sorted(set(x['shot'] for x in s)):
        tr=[x for x in s if x['shot']!=shot]; o={}
        for x in tr: o.setdefault(x['player'],[]).append(feat[x['track']])
        ids=list(o); P=np.array([np.median(o[p],0) for p in ids])
        for x in s:
            if x['shot']!=shot or x['player'] not in o: continue
            d=np.linalg.norm(P-feat[x['track']],axis=1)
            (hit if ids[int(np.argmin(d))]==x['player'] else miss).append(x)
    f=lambda L: sum(len(multi[x['track']])>1 for x in L)
    dur=lambda L: np.median([tracks[x['track']]['lastT']-tracks[x['track']]['firstT'] for x in L])
    print(film,'misses',len(miss),'on multi-player tracks',f(miss),'median len',dur(miss),'| hits',len(hit),'multi',f(hit),'median len',dur(hit))
