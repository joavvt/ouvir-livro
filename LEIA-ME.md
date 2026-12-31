# Ouvir livro

Fotos de páginas → texto → narração em português. App pessoal, grátis, sem servidor próprio e sem conta.

- **Voz:** Supertonic 3, no próprio aparelho. Baixa 170 MB na primeira narração. O modo turbo (WebGPU) baixa mais 128 MB.
- **Leitura das fotos:** Tesseract, no próprio aparelho. Opcional e paga: Claude, com chave da Anthropic.
- **No iPhone:** abra o endereço no Safari, Compartilhar, Adicionar à Tela de Início.
- **Dados:** até 5 partes (texto e áudio) ficam guardadas no aparelho, até serem apagadas no app.
- **Preparo:** a narração começa a tocar no primeiro trecho pronto, enquanto o resto é preparado.

Publicar: GitHub Pages, em Settings, Pages, branch `main`, pasta `/docs`.

Testes: `node --test test/lib.test.mjs`, `node test/e2e.cjs` e `node test/partes.cjs` (precisam de ffmpeg e Playwright).

Licenças de terceiros: voz em `docs/voz/LEIA-ME.md`; onnxruntime-web (MIT), lamejs (LGPL), Tesseract (Apache 2.0), SDK da Anthropic (MIT).
