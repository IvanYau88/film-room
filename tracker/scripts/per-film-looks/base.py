import sys; sys.path.insert(0, '/tmp/claude-0/s/130447061082/scratchpad/looks')
from common import *
for film in FILMS:
    rows = all_tracks(film); feat = {r['id']: r['look'] for r in rows}
    s = samples(film)
    print(film, len(rows), 'tracks', len(s), 'named samples', len(set(x['player'] for x in s)), 'players', sum(r['first'] is not None for r in rows), 'with first/last')
    print('  ', fmt('raw median', evaluate(s, feat)))
    print('  ', fmt('whiten median', evaluate(s, feat, whiten_fit(feat))))
    print('  ', fmt('raw 3-nearest', evaluate(s, feat, player_dist=3)))
