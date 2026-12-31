Voz: Supertonic 3, da Supertone Inc. Código sob licença MIT. Modelo sob OpenRAIL-M: o texto está em
LICENCA-MODELO.txt e as restrições de uso do Anexo A valem também para quem usar esta cópia.

Arquivos modificados em relação ao original (https://huggingface.co/Supertone/supertonic-3):
- `duration_predictor.int8.onnx` e `text_encoder.int8.onnx`: do projeto sherpa-onnx.
- `vector_estimator.q8.onnx`: feito para este site com os dois programas de `ferramentas/`, a partir do original.
- `vocoder.fp16.onnx`: meia precisão, de https://huggingface.co/vikasghodke/supertonic-3-fp16-onnx.
- `voice.bin` e `unicode_indexer.bin`: vozes e tabela de letras no formato do sherpa-onnx.
