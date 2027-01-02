import json,sys,collections
C=sys.argv[1]
dbs=['sqljs','postgres','mysql']; modes=['nopipe','pipe']
def load(v,db,m): return json.load(open(f'{C}/out-{v}-{db}-{m}.json'))
def short(r):
    b=r['body']
    if isinstance(b,dict):
        if 'items' in b and 'total' in b:
            ids=[(i.get('email') or i.get('title') or i.get('id')) for i in b['items']]
            return f"{r['status']} total={b['total']} items={ids}"
        if 'message' in b and 'statusCode' in b: return f"{r['status']} {json.dumps(b['message'])[:110]}"
    return f"{r['status']} {json.dumps(b)[:130]}"
summary=collections.OrderedDict()
identical=0; total=0
for db in dbs:
    for m in modes:
        a,b,c=load('2.6.1',db,m),load('2.6.2',db,m),load('new',db,m)
        for k in c:
            total+=1
            if json.dumps(a.get(k),sort_keys=True)!=json.dumps(b.get(k),sort_keys=True):
                summary.setdefault(('2.6.1 vs 2.6.2',k),[]).append((db,m,short(a[k]),short(b[k])))
            if json.dumps(b.get(k),sort_keys=True)==json.dumps(c.get(k),sort_keys=True): identical+=1
            else: summary.setdefault(('2.6.2 vs new',k),[]).append((db,m,short(b[k]),short(c[k])))
print(f'compared {total} results (per database and pipe mode); identical between 2.6.2 and new: {identical}')
for (pair,k),rows in summary.items():
    where=sorted(set(f'{d}/{m}' for d,m,_,_ in rows))
    print(f'\n[{pair}] {k}   ({len(where)}/6: {", ".join(where)})')
    seen=set()
    for d,m,x,y in rows:
        if (x,y) in seen: continue
        seen.add((x,y)); print(f'    before: {x}\n    after : {y}')
