# 🌐 BRMATCHED — Servidor Multiplayer Online (v3.0)

Servidor oficial de salas multiplayer online do **BRMATCHED** (Node.js >= 18, zero dependências externas, REST + Server-Sent Events em tempo real com privacidade de mão/baralho).

- **10 Heróis:** Medusa, Rei Arthur, Alice, Sinbad, Pé-Grande, Robin Hood, Sherlock Holmes, Drácula, Homem Invisível e Jekyll & Hyde.
- **6 Arenas:** Marmoreal, Sarpedon, Floresta de Sherwood, Yukon, Soho e Mansão Baskerville.

## 🚀 Deploy gratuito em 1 clique no Render.com

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/brmatched/brmatched-online-server)

1. Clique no botão **Deploy to Render** acima (ou acesse `https://render.com/deploy?repo=https://github.com/brmatched/brmatched-online-server`).
2. Entre com sua conta do **GitHub**.
3. Confirme o plano **Free** e clique em **Apply / Deploy**.
4. Em ~1 minuto o Render gera a URL HTTPS fixa (ex.: `https://brmatched-online.onrender.com`).
5. Teste abrindo `/api/health` e cole a URL no jogo (**Salas Online**).

## 💻 Rodar localmente

```bash
npm start
```

Health check: `http://localhost:8787/api/health`
