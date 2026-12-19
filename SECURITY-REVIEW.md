# Revisão de segurança — 19/12/2026

Projeto: AI Limits 1.6.1, aplicativo desktop Electron/Node.js para Windows x64.

## Resultado

Não foram encontrados indícios de vírus, Metasploit, Meterpreter, shell reverso, mineração ou envio de credenciais para terceiros no código do projeto examinado. Isso não constitui garantia de ausência de malware nem certificação de segurança.

O Microsoft Defender concluiu duas verificações personalizadas, com remediação desativada: a pasta do projeto antes da instalação das dependências e a pasta `node_modules` depois. Ambas retornaram `found no threats`.

## Escopo e verificações

- Revisão dos scripts principais, preload, integração nativa Win32, páginas HTML, traduções, scripts de instalação e empacotamento.
- Destinos de rede no aplicativo: domínios de OpenAI/ChatGPT e Anthropic/Claude; callback OAuth em loopback. README e metadados também incluem GitHub e o site do autor, artflow.dev.
- As 420 entradas externas do lockfile usam `registry.npmjs.org` e possuem hashes de integridade. Isso verifica a origem declarada e a integridade esperada, não a inocuidade de cada pacote.
- Instalação com `npm ci --ignore-scripts`, evitando executar automaticamente os scripts das dependências.
- Verificação de sintaxe aprovada nos seis arquivos JavaScript do projeto e nos scripts das três páginas HTML.
- Auditoria online do npm: 24 dependências afetadas, sendo 11 moderadas, 12 altas e 1 crítica. Detalhes em `dependency-audit.json`. Inclui ferramentas de compilação e Electron; nem todo alerta se aplica ao aplicativo Windows em execução.

## Ressalvas

- Electron 33.2.1 está fora de suporte: https://www.electronjs.org/blog/electron-36-0 . Atualizar Electron e a cadeia de compilação antes de tratar esta versão como adequada para uso com credenciais sensíveis.
- O aplicativo lê automaticamente credenciais existentes de Claude Code e Codex CLI para consultar uso nos respectivos serviços.
- `saveAuth()` grava tokens sem criptografia se `safeStorage.isEncryptionAvailable()` retornar falso.
- A inicialização com o Windows é ativada no primeiro uso da versão empacotada.
- Campos provenientes de APIs, como o nome do plano, são interpolados em `innerHTML` sem escape; as páginas permitem scripts inline na CSP. Recomenda-se renderizar esses valores como texto.
- O instalador não possui assinatura digital configurada e encerra cópias em execução de `AI Limits.exe` durante instalação.

Nenhum login, instalação do aplicativo ou execução da interface foi realizado como parte desta revisão. A revisão não inclui análise dinâmica de todo o comportamento nem auditoria manual completa do código transitivo das dependências.

## Compilação e artefato

`npm run build` terminou com código 0. Instalador: `dist/AI-Limits-Setup-1.6.1.exe` (89.440.598 bytes), Windows x64, sem assinatura digital.

SHA-256: `2874056DBB64161A15EE7D7159CC5065BD6070CB870941CB324E397BEE2780BD`.

O Defender também verificou a pasta `dist` e retornou `found no threats`. A biblioteca nativa Koffi para Windows x64 está presente no pacote. Os sete arquivos de código e interface dentro do ASAR correspondem exatamente aos arquivos locais revisados. O funcionamento da interface e dos logins não foi testado.

## Ajuste local 1.6.2

Após a revisão inicial, foram alterados o posicionamento e o fundo do widget, adicionada uma preferência de distância da borda esquerda e atualizada a versão para 1.6.2. As dependências permaneceram nas mesmas versões. A compilação 1.6.2 terminou com código 0, os arquivos alterados dentro do ASAR corresponderam ao código local e o Defender verificou `dist/AI-Limits-Setup-1.6.2.exe` sem encontrar ameaças. Foram verificadas a sintaxe, as coordenadas e os limites do posicionamento e as traduções do campo novo; o resultado visual no desktop não foi validado nesta sessão.
