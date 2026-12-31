# python 2-oito-bits.py separado.onnx vector_estimator.q8.onnx tudo
# convoluções 1x1 viram multiplicação de matrizes em 8 bits de verdade
import onnx,numpy as np,sys
from onnx import helper as h,numpy_helper as nh
src,dst,lado=sys.argv[1:];m=onnx.load(src);g=m.graph;I={i.name:nh.to_array(i) for i in g.initializer};out=[];new=[];c=0
def q8(W): # por coluna, simétrico
    s=np.maximum(abs(W).max(0),1e-8)/127;return np.clip(np.round(W/s),-127,127).astype(np.int8),s.astype(np.float32)
for n in g.node:
    w=I.get(n.input[1]) if n.op_type=='Conv' else None
    if w is not None and w.ndim==3 and w.shape[2]==1 and w.shape[1]>1 and w.shape[0]*w.shape[1]>5e5 and (lado=='tudo' or f'pwconv{lado}' in n.name):
        W=w[:,:,0].T;p='q%d_'%c;c+=1;B,s=q8(W);new+=[nh.from_array(B,p+'B'),nh.from_array(s,p+'s'),nh.from_array(np.zeros(len(s),np.int8),p+'z')]
        out+=[h.make_node('Transpose',[n.input[0]],[p+'x'],p+'t1',perm=[0,2,1]),
          h.make_node('DynamicQuantizeMatMul',[p+'x',p+'B',p+'s',p+'z']+([n.input[2]] if len(n.input)>2 else []),[p+'y'],p+'mm',domain='com.microsoft'),
          h.make_node('Transpose',[p+'y'],[n.output[0]],p+'t2',perm=[0,2,1])]
    else: out.append(n)
del g.node[:];g.node.extend(out);g.initializer.extend(new);use={i for n in out for i in n.input};k=[i for i in g.initializer if i.name in use];del g.initializer[:];g.initializer.extend(k)
if not any(o.domain=='com.microsoft' for o in m.opset_import): m.opset_import.append(h.make_opsetid('com.microsoft',1))
onnx.save(m,dst);print(dst,c)
