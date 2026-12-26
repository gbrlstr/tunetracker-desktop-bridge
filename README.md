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

Use o comando único de release (ele valida a sintaxe, atualiza `package.json`/`package-lock.json`, gera o build Windows, faz commit, cria a tag e envia para o GitHub):

```bash
npm run release -- 1.0.2     # versão específica
npm run release -- patch     # 1.0.1 -> 1.0.2
npm run release -- minor     # 1.0.1 -> 1.1.0
npm run release -- major     # 1.0.1 -> 2.0.0
```

Opções úteis:
```bash
npm run release -- 1.0.2 --no-push        # só atualiza versão e gera build local em dist/
npm run release -- 1.0.2 --local-publish  # publica direto da máquina (exige GH_TOKEN)
```

Ao fazer push da tag, o GitHub Actions (`.github/workflows/release.yml`) gera e publica o `.exe` + `latest.yml` na aba **Releases**, e todos os apps instalados atualizam automaticamente em segundo plano (verificação 5s após abrir e a cada 4h, ou pelo botão **Verificar atualizações**).

> Para o auto-update funcionar sem token, o repositório `gbrlstr/tunetracker-desktop-bridge` precisa ser **público**.

## Configuração salva
- Arquivo: `%APPDATA%\TuneTrackerBridge\config.json`
- Permite configurar `apiUrl` na seção **Avançado (URL da API)** do app (ex: `https://api.tunetrackerpro.com/v1` para produção).
