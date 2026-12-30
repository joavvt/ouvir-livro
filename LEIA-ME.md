# Ouvir livro

Fotos de páginas → texto → narração em português. App pessoal, grátis, sem servidor próprio e sem conta.

- **Voz:** Supertonic 3, no próprio aparelho. Baixa 145 MB na primeira narração.
- **Leitura das fotos:** Tesseract, no próprio aparelho. Opcional e paga: Claude, com chave da Anthropic.
- **No iPhone:** abra o endereço no Safari, Compartilhar, Adicionar à Tela de Início.
- **Dados:** texto e áudio ficam no aparelho e são apagados no fim da escuta.

Publicar: GitHub Pages, em Settings, Pages, branch `main`, pasta `/docs`.

Testes: `node --test test/lib.test.mjs` e `node test/e2e.cjs` (precisam de ffmpeg e Playwright).

Licenças de terceiros: voz em `docs/voz/LEIA-ME.md`; onnxruntime-web (MIT), lamejs (LGPL), Tesseract (Apache 2.0), SDK da Anthropic (MIT).
