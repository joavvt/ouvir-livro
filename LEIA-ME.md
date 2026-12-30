# Ouvir livro

Fotos de páginas → texto → narração. App pessoal, sem servidor próprio.

- **Voz:** ElevenLabs. A chave precisa das permissões de Text to Speech, leitura de Voices e Models, e escrita em History.
- **Leitura das fotos:** Claude (chave da Anthropic, opcional) ou Tesseract no próprio aparelho.
- **No iPhone:** abra o endereço no Safari, Compartilhar, Adicionar à Tela de Início. Coloque as chaves já dentro do app instalado.
- **Dados:** o texto e o áudio ficam no aparelho até o fim da escuta. Depois são apagados, junto com os trechos no histórico da ElevenLabs.

Publicar: GitHub Pages, em Settings, Pages, branch `main`, pasta `/docs`.

Testes: `node --test test/lib.test.mjs` e `node test/e2e.cjs` (precisam de ffmpeg e Playwright).
