'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const args = process.argv.slice(2);
const flags = new Set(args.filter((a) => a.startsWith('--')));
const target = args.find((a) => !a.startsWith('--'));

const noPush = flags.has('--no-push');
const localPublish = flags.has('--local-publish');

const ALLOWED_BUMPS = new Set(['patch', 'minor', 'major']);
const SEMVER_RE = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;

function printUsage() {
  console.log('');
  console.log('Uso:');
  console.log('  npm run release -- <versão|patch|minor|major> [--no-push] [--local-publish]');
  console.log('');
  console.log('Exemplos:');
  console.log('  npm run release -- 1.0.2          # Atualiza para 1.0.2, faz build, commit, tag e push');
  console.log('  npm run release -- patch          # Incrementa patch (1.0.1 -> 1.0.2) e publica');
  console.log('  npm run release -- minor          # Incrementa minor (1.0.1 -> 1.1.0) e publica');
  console.log('  npm run release -- 1.0.2 --no-push  # Atualiza versão e faz build local sem commit/push');
  console.log('  npm run release -- 1.0.2 --local-publish  # Publica direto da sua máquina (exige GH_TOKEN)');
  console.log('');
}

function run(cmd, envOverrides = {}) {
  console.log(`\n> ${cmd}`);
  execSync(cmd, {
    cwd: ROOT,
    stdio: 'inherit',
    env: { ...process.env, ...envOverrides },
  });
}

if (!target || (!ALLOWED_BUMPS.has(target) && !SEMVER_RE.test(target))) {
  console.error('Erro: informe uma versão válida (ex: 1.0.2, patch, minor ou major).');
  printUsage();
  process.exit(1);
}

try {
  // 1. Validar sintaxe dos arquivos JS principais
  console.log('=== [1/4] Validando sintaxe JS ===');
  for (const file of [
    'src/main.js',
    'src/bridge-core.js',
    'src/preload.js',
    'src/renderer/renderer.js',
  ]) {
    run(`node --check ${file}`);
  }

  // 2. Atualizar versão em package.json e package-lock.json
  console.log(`\n=== [2/4] Atualizando versão (${target}) ===`);
  run(`npm version ${target} --no-git-tag-version`);
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const newVersion = pkg.version;
  console.log(`Nova versão: v${newVersion}`);

  // 3. Build do instalador Windows (.exe + latest.yml)
  const buildScript = localPublish ? 'publish:win' : 'build:win';
  console.log(`\n=== [3/4] Gerando build Windows (${buildScript}) ===`);
  run(`npm run ${buildScript}`, { CSC_IDENTITY_AUTO_DISCOVERY: 'false' });

  // 4. Commit, tag e push para disparar GitHub Actions Release
  if (noPush) {
    console.log(`\n=== [4/4] --no-push ativo: pulando commit/tag/push ===`);
    console.log(`\nConcluído! Instalador v${newVersion} gerado em dist/.`);
  } else {
    console.log(`\n=== [4/4] Commit, tag v${newVersion} e push ===`);
    run('git add -A');
    const pendingChanges = execSync('git status --porcelain', {
      cwd: ROOT,
      encoding: 'utf8',
    }).trim();
    if (pendingChanges) {
      run(`git commit -m "release: v${newVersion}"`);
    } else {
      console.log('Sem alterações para commitar, seguindo para tag/push...');
    }

    const existingTag = execSync(`git tag -l v${newVersion}`, {
      cwd: ROOT,
      encoding: 'utf8',
    }).trim();
    if (!existingTag) {
      run(`git tag -a v${newVersion} -m "Release v${newVersion}"`);
    } else {
      console.log(`Tag v${newVersion} já existe, seguindo para push...`);
    }

    run('git push origin HEAD --tags');
    console.log(`\nRelease v${newVersion} enviada! O GitHub Actions vai publicar o instalador e o auto-update.`);
  }
} catch (err) {
  console.error(`\nFalha no processo de release: ${err?.message || err}`);
  process.exit(1);
}
