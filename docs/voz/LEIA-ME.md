Voz: Supertonic 3, da Supertone Inc. Código sob licença MIT. Modelo sob OpenRAIL-M: o texto está em
LICENCA-MODELO.txt e as restrições de uso do Anexo A valem também para quem usar esta cópia.

Arquivos modificados em relação ao original (https://huggingface.co/Supertone/supertonic-3):
- `vector_estimator.int8.onnx`: comprimido para int8 pelo projeto sherpa-onnx.
- `vocoder.fp16.onnx` e `vector_estimator.fp16.*.bin` (dividido em dois): meia precisão, de
  https://huggingface.co/vikasghodke/supertonic-3-fp16-onnx. Pesos conferidos com os originais.
- `voice.bin` e `unicode_indexer.bin`: vozes e tabela de letras no formato do sherpa-onnx.
