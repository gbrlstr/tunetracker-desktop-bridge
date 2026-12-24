# TuneTracker Desktop Bridge

App desktop **Electron** para Windows 10/11 que lê a música tocando no computador via **SMTC nativo do Windows** (Spotify, YouTube Music e YouTube) e envia em tempo real para o widget OBS do TuneTracker PRO — **sem precisar da API do Spotify**.

## Recursos
- **App desktop nativo** com **System Tray** (fica ativo na bandeja ao fechar a janela)
- **Iniciar junto com o Windows** (ativável na interface ou no menu da bandeja)
- **Filtro inteligente com prioridade:** `1. Spotify > 2. YouTube Music > 3. YouTube`
- **Auto-filtro de lives e abas não musicais** (Twitch, Kick, Netflix, etc.)
- **Auto-update via GitHub Releases** (`electron-updater`): baixa atualizações em segundo plano e oferece botão para reiniciar e atualizar

## Desenvolvimento local

```bash
npm install
npm start
```

> Modo legado (sem Electron, UI web local em `http://127.0.0.1:41920`):
> ```bash
> npm run start:cli
> ```

## Gerar instalador `.exe` (Windows)

```bash
npm run build:win
```

Os arquivos são gerados em `dist/`:
- `TuneTracker Desktop Bridge Setup x.x.x.exe` (instalador NSIS)
- `latest.yml` (manifesto lido pelo auto-updater)

## Como publicar atualizações automáticas (GitHub Releases)

1. Em `package.json`, troque `SEU_USUARIO_GITHUB` e `tunetracker-desktop-bridge` dentro de `"build.publish"` pelo seu usuário/organização e repositório no GitHub.
2. Envie este projeto (`tunetracker-desktop-bridge`) para esse repositório no GitHub (o workflow em `.github/workflows/release.yml` já está configurado).
3. Quando quiser lançar uma nova versão:
   ```bash
   # Atualize "version" em package.json (ex: 1.0.1)
   git add .
   git commit -m "release: v1.0.1"
   git tag v1.0.1
   git push origin main --tags
   ```
4. O GitHub Actions gera automaticamente o `.exe` + `latest.yml` e publica na aba **Releases**.
5. Todos os usuários que já instalaram o app recebem a atualização automaticamente em segundo plano (verificação 5s após abrir e a cada 4h, ou pelo botão **Verificar atualizações**).

## Configuração salva
- Arquivo: `%APPDATA%\TuneTrackerBridge\config.json`
- Permite configurar `apiUrl` na seção **Avançado (URL da API)** do app (ex: `https://api.tunetrackerpro.com/v1` para produção).
