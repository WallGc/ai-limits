# Manutenção deste fork

Este fork mantém ajustes locais do AI Limits e permite revisar atualizações do projeto original antes de incorporá-las.

- Fork: https://github.com/WallGc/ai-limits
- Original (`upstream`): https://github.com/freeman0204/ai-limits
- `main`: versão com as nossas modificações.

## Modificações locais

- Widget com fundo sólido nos temas claro e escuro.
- Distância inicial de 184 pixels lógicos da borda esquerda, para deixar espaço para a previsão do tempo.
- Campo **Distância da borda esquerda** nas configurações, com valor salvo entre execuções.
- Posicionamento limitado à largura da barra; popup acompanha a posição escolhida.
- Versão local inicial: 1.6.2. Essa numeração é independente das versões futuras do autor.

## Preferências e contas

As preferências ficam em `settings.json` e os tokens em `auth.bin`, dentro da pasta de dados do aplicativo em `%APPDATA%`. Use o item de menu que abre o log para localizar a pasta real. Esses arquivos não fazem parte do repositório e não devem ser publicados.

Uma atualização normal pelo instalador preserva essa pasta. Manter o nome do aplicativo e `appId` evita trocar a identidade da instalação. Antes de atualizações maiores, faça uma cópia privada da pasta de dados com o aplicativo fechado. Não envie essa cópia ao GitHub.

## Revisar uma atualização

Comece com `git status`: salve qualquer trabalho pendente em um commit antes de continuar. Na pasta deste projeto:

```powershell
git switch main
git pull --ff-only origin main
git fetch upstream
git log --oneline main..upstream/main
git diff main...upstream/main
```

O log lista commits novos do original. O diff com três pontos mostra as mudanças do autor desde a base comum, sem confundi-las com nossas personalizações. Examine especialmente dependências, scripts de instalação, destinos de rede e acesso a credenciais. Esses comandos não incorporam a atualização.

## Incorporar sem descartar nossas mudanças

Crie uma branch com um nome novo para cada revisão, por exemplo:

```powershell
git switch -c update/upstream-2026-12-19
git merge --no-commit --no-ff upstream/main
```

Se houver conflitos, ajuste os arquivos preservando o comportamento desejado de ambos os lados e use `git add` nos arquivos resolvidos. Compare o resultado com a lista de modificações acima. O merge mantém o histórico, mas não consegue decidir automaticamente entre alterações incompatíveis.

Antes de instalar dependências, revise alterações de scripts em `package.json` e no lockfile. Depois de confiar no conteúdo:

```powershell
npm.cmd ci
npm.cmd audit
npm.cmd run build
git diff --cached
git commit -m "Merge reviewed upstream changes"
git push -u origin update/upstream-2026-12-19
```

Se o merge disser que já está atualizado, não haverá merge para concluir. Se quiser abandonar um merge ainda não concluído, use `git merge --abort` antes de fazer outras alterações.

Abra um pull request **no seu fork**, da branch de atualização para `main`. Confira o widget, o ajuste de posição, as contas e as preferências. Faça o merge do PR quando a revisão estiver concluída. Depois:

```powershell
git switch main
git pull --ff-only origin main
npm.cmd run build
```

Para testar localmente, instale o executável gerado em `dist`. As atualizações do autor só chegam ao aplicativo depois de revisadas, incorporadas ao fork e publicadas como uma release estável deste fork.

## Publicar atualizações automáticas

A partir da versão 1.6.3, o aplicativo consulta exclusivamente as releases públicas de `WallGc/ai-limits` ao abrir (após 15 segundos) e a cada 6 horas. Ele baixa versões estáveis mais novas em segundo plano, instala ao sair e oferece **Reiniciar e atualizar** no menu da bandeja. O mesmo menu permite verificar manualmente e tentar novamente em caso de erro de rede. Prereleases e downgrades não são aceitos. As versões anteriores precisam da instalação manual da 1.6.3 uma vez para receber esse recurso.

Depois de incorporar e testar uma atualização em `main`, escolha uma versão maior que a última release do seu fork, independentemente da numeração do autor:

```powershell
npm.cmd version patch
git push origin main
git push origin --tags
```

`npm version patch` atualiza `package.json` e o lockfile, cria o commit e a tag `vX.Y.Z`. É preciso estar com a árvore de trabalho limpa. A tag deve apontar para o código revisado. Para enviar somente a tag nova, prefira `git push origin vX.Y.Z` no lugar de `--tags`.

O workflow `.github/workflows/release.yml` compila e testa no Windows. Ele cria uma release em rascunho, envia o instalador `.exe`, seu `.blockmap` e o `latest.yml` da mesma compilação e só então publica a release. Uma release já publicada não é substituída. Falhas anteriores à publicação deixam o rascunho sem distribuição automática; depois de corrigir a causa, reexecute o workflow. O workflow usa o `GITHUB_TOKEN` temporário do Actions; nenhum token GitHub é embutido no aplicativo.

Para publicar manualmente, use os três arquivos de uma única compilação em uma release estável com tag e versão correspondentes. Não misture instalador e metadados de builds diferentes. Nunca publique uma versão do projeto original diretamente no seu fork sem antes incorporar nossas alterações. Confira **Actions** e **Releases** no GitHub para acompanhar a publicação.

O aplicativo continua usando a mesma identidade e pasta de dados, preservando posição, idioma, opções e contas durante a atualização. O instalador permanece sem assinatura digital configurada; os hashes de atualização não substituem uma assinatura de editor.

Evite sincronização forçada, `reset --hard` ou substituir os arquivos pelos do original: essas operações podem descartar as personalizações. O fluxo deste guia usa merge e revisão manual.

## Segurança

A revisão inicial está em `SECURITY-REVIEW.md`; o resultado da auditoria inicial, em `dependency-audit.json`. São registros de uma versão e data específicas, não uma garantia sobre futuras atualizações. A versão inicial possui dependências com vulnerabilidades conhecidas que ainda precisam ser atualizadas.
