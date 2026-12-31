# python 1-separar.py vector_estimator.onnx separado.onnx
# acrescenta a entrada "lotes" (2 = completo, 1 = só com o texto) e devolve a velocidade crua
import onnx,sys,collections
from onnx import helper as h,TensorProto as T,numpy_helper as nh
src,dst=sys.argv[1:];m=onnx.load(src);g=m.graph;init={i.name:nh.to_array(i) for i in g.initializer}
con={}
for n in g.node:
    for i in n.input: con.setdefault(i,[]).append(n)
print(collections.Counter(n.op_type for n in g.node if 'Integer' in n.op_type or 'Quant' in n.op_type or n.op_type in('Conv','MatMul')))
print('tiles',[(n.name,n.input[1],init.get(n.input[1])) for n in g.node if n.op_type=='Tile'])
cat=[n for n in g.node if n.op_type=='Concat' and next(a.i for a in n.attribute if a.name=='axis')==0 and any(x in init and init[x].ndim==3 for x in n.input) or (n.op_type=='Concat' and any('Tile_output' in x or 'Expand' in x or x in('text_emb','style_ttl') for x in n.input))]
print('concats',[(n.name,list(n.input)) for n in cat])
top=[n.output[0] for n in g.node if n.op_type=='Tile' and n.input[1]=='onnx::Tile_1065']+[n.output[0] for n in cat]
g.input.append(h.make_tensor_value_info('lotes',T.INT64,[1]))
g.initializer.extend([nh.from_array(__import__('numpy').array([0],'int64'),'z0')])
out=[]
for n in g.node:
    for k,o in enumerate(n.output):
        if o in top: n.output[k]=o+'_cheio'
    out.append(n)
    for o in list(n.output):
        if o.endswith('_cheio') and o[:-6] in top: out.append(h.make_node('Slice',[o,'z0','lotes','z0'],[o[:-6]],name='corta_'+n.name))
v='/vector_estimator/vector_field/proj_out/Mul_output_0'
need={v};keep=[]
for n in reversed(out):
    if any(o in need for o in n.output): keep.append(n);need|=set(n.input)
del g.node[:];g.node.extend(reversed(keep));del g.output[:];g.output.append(h.make_tensor_value_info(v,T.FLOAT,None))
used=[i for i in g.initializer if i.name in need];del g.initializer[:];g.initializer.extend(used)
del g.value_info[:];print('entradas',[i.name for i in g.input if i.name in need]);onnx.save(m,dst)
