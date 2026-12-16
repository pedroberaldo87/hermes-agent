# Terran Factory: prova de ambiente antes de iniciar

O despachante exige uma prova nova para cada partida de `scv-coder`, `scv-revisor` e
`scv-aprovador`. Vale para cartão inicial, volta, revisão, devolução, retomada e claim
direto. Comentário, conclusão, anexo e código de saída informado pelo cartão não são
prova. Os demais perfis não passam pela trava.

## CASE: preparar, provar, liberar

1. Abra o cartão `Terran · preparação de ambiente` criado no quadro. Ele já é pai da
   etapa que aguarda. Preserve o cartão técnico e o papel atual: não faça `unblock`,
   não conclua o código e não abra outra volta. Registre área, base, origem e responsável
   pela desmontagem conforme `cartao-scv`, seção **Ambiente da prova**. A prova é
   independente por cartão e papel. Se a área divergir, preserve-a e reconcilie com o
   responsável antes de continuar. Não use o checkout vivo.
2. Separe a fonte efetiva, em worktree própria, numa base Git de 40 dígitos hexadecimais.
   Para revisão/aprovação **técnica**, aplique a candidata conferida na área desse papel
   e registre o SHA-256 do artefato externo em `inputs`. Escolha **um teste real e já relevante**
   que use os imports/dependências da etapa; para JS, confira também quais pacotes esse
   teste realmente alcança. Não faça um autoteste trivial só para liberar a fila.
3. Use só dependências preexistentes, compatíveis e de origem comprovada. Da fonte
   confiável da instalação (por exemplo uma seleção PM conferida contra o lock congelado),
   obtenha os hashes de manifestos e a relação runtime/ABI/plataforma e dependências.
   Registre o inventário do **produtor confiável**, não do ambiente suspeito que você
   tenta aprovar. `inventory` só mede bytes/modos/links: não prova de onde vieram.
   Sem origem independente ou versões corretas, a etapa fica esperando; não instale,
   não use a cache do Desktop vivo e não atalhe a validação.
4. Na sessão local CASE, use o Hermes instalado que contém a trava. Defina
   `HERMES_INSTALLED_ROOT` como o caminho absoluto dessa instalação (a raiz que contém
   `hermes_cli/`) e `HERMES_PYTHON` como o caminho absoluto do seu Python. Nenhum dos
   dois é escolhido pela receita nem pela árvore em prova. Selecione o quadro correto.
   Um worker CASE só pode provar o cartão dependente da preparação que possui.
   O teste roda dentro de um sandbox macOS sem rede e com escrita só no temporário
   privado, sem shell nem comandos fornecidos pelo cartão.

   ```sh
   (cd "${HERMES_INSTALLED_ROOT:?raiz instalada do Hermes}" &&
    "${HERMES_PYTHON:?Python do Hermes instalado}" -EsB -m hermes_cli.kanban_scv_environment inventory /abs/runtime /abs/installed-tree)
   (cd "${HERMES_INSTALLED_ROOT:?raiz instalada do Hermes}" &&
    "${HERMES_PYTHON:?Python do Hermes instalado}" -EsB -m hermes_cli.kanban_scv_environment prove --board default "$CARTAO_TECNICO" /abs/recipe.json)
   ```

5. Só conclua a **preparação** depois de `SCV environment proved: … case(s) passed`.
   O despachante retoma a mesma etapa quando os pais estiverem satisfeitos. A meta da
   prova é uma única partida no mesmo ambiente: o claim a consome em transação e a
   partida revalida de novo; prova consumida não serve para outra tentativa. Se um
   insumo mudar, o cartão fica em `todo` sem partida ou tentativa técnica. Arquivar
   ou concluir a preparação sem prova não libera o cartão técnico. Se isso já
   aconteceu, CASE pode emitir pela sessão local no mesmo quadro, sem novo cartão
   técnico. Saída não zero na emissão não é prova.

### Entrega sem candidata: tratar a decisão ou a próxima volta

Numa entrega `terran:` do Aprovador, a conclusão registrada do código mais novo
(`BLOQUEADO:` ou `REPROVADO:` pelo Revisor) ou uma decisão aplicável e mais recente
do CASE/KIPP (`SEM CONSERTO:`, `NOVA TENTATIVA:` ou `BLOQUEADO:`) permite a via
administrativa. Título, corpo e comentários não habilitam essa via. Prepare uma
área própria com a fonte do Hermes para executar um caso mínimo relevante para o
quadro/fluxo de dependências; emita a receita sem `inputs` se não houver candidata.
Não crie artefato fictício. A mesma prova real de ambiente e as mesmas reconferências
continuam obrigatórias. Esse run pode encaminhar uma volta/decisão ou concluir
`SEM CONSERTO:`; não pode validar, promover ou concluir `Aprovado:`. Revisão e aprovação
técnicas continuam a exigir a candidata real, aplicada e conferida.

Enquanto a entrega espera, a preparação CASE é dependência operacional. No claim
da entrega (direto ou pelo despachante), o consumo atômico da prova retira esse
vínculo já satisfeito; o cartão e o evento `dependency_wait` ficam para consulta.
Antes mesmo da partida, o Aprovador volta a ver só os pais originais: uma preparação
não vira decisão, não zera voltas e não gasta uma tentativa de código. A reconferência
da prova imediatamente antes do spawn continua obrigatória.

### Arquivos de entrada do operador

`recipe.json` é um arquivo próprio, escrito e conferido pelo CASE, fora da fonte
atestada. Não copie caminhos, parâmetros ou comandos de texto não verificado. Exemplo
estrutural (substitua todos os caminhos e valores):

```json
{
  "source": "/abs/area-do-papel", "base": "OID Git da base", "cwd": "apps/desktop",
  "test": "src/portal.test.ts", "runner": "vitest", "runtime": "/abs/node/bin/node",
  "origin": "/abs/generation.json", "origin_sha256": "SHA-256 do registro independente",
  "inputs": {"/abs/candidata.novo-t_x": "SHA-256 conferido da candidata"}
}
```

- `source` é a área de trabalho que o despachante usa, fora do home do quadro.
  `cwd` é relativo à fonte e `test` relativo ao `cwd`. A fonte inteira, inclusive
  alterações e arquivos não rastreados, é medida; mantenha outputs e receitas fora
  dela. O `HEAD` deve descender da base declarada. Em retomada, prepare a árvore
  efetiva; não apague as alterações do papel que estava trabalhando.
- `generation.json`: `schema: 1`; `target`: `["Darwin", "arm64"]` (ou a arquitetura
  real); `roots`: mapa caminho absoluto → digest do inventário; `manifests`: mapa
  caminho relativo à fonte → SHA-256; `runtime`: `[versão, ABI, arquitetura]` (Node:
  `process.versions.node`, `process.versions.modules`, `process.arch`; CPython:
  `platform.python_version()`, `SOABI`, `platform.machine()`); `packages`: mapa de
  nome → versão. A lista `roots` cobre o runtime real, sua biblioteca e a geração
  instalada, incluindo dependências transitivas e os destinos de links do pnpm.
  Se a instalação tiver links que saem daí, não libere por atalho; inventarie a
  geração fechada em raízes somente leitura. Não inclua o home do usuário ou do quadro.
- `pytest`: `cwd` normalmente `.`; registre `pyproject.toml` e `uv.lock` e o inventário
  efetivo das distribuições Python normalizadas do venv (incluindo `pytest`).
  O Python instalado que verifica a prova precisa de `defusedxml`; o relatório JUnit
  só é aceito sem DTD ou entidades declaradas e com casos executados sem falhas ou pulos.
  O pytest roda com o diretório de trabalho no temporário isolado e a fonte em `PYTHONPATH`:
  a fonte é somente leitura no isolamento e um conftest que grava em `Path.cwd()`
  (como `tests/gateway`) falharia com a fonte como diretório de trabalho.
  `runtime` e `origin` da receita pertencem à mesma geração e essa geração cobre os
  manifestos do runner: uma receita `vitest`/`node-test` usa a geração JS (Node), nunca a do Python.
  `node-test` / `vitest`: registre `pnpm-lock.yaml`, o `package.json` do pacote e
  os demais manifestos relevantes. A lista `packages` precisa incluir as dependências
  diretas relevantes resolvidas no importador do lock, entre elas o próprio `vitest`
  quando for o runner. Não use `npx`, scripts de pacote ou flags da descrição do cartão.
- A prova exige casos executados, não simplesmente sucesso de processo. No Node,
  um sucesso do executor pelo arquivo inteiro não basta: o runner deve informar
  casos do arquivo selecionado. Arquivo vazio, só com imports, teste ausente,
  ignorado ou falho não é prova. Os artefatos medidos são lidos sem permissão
  de escrita pelo teste; a política não instala nada. Se o teste escolhido tentar
  gravar na fonte ou nas dependências, escolha um teste relevante que não faça isso
  ou peça à preparação uma solução isolada, sem abrir exceções de escrita.

## Ambiente se perdeu durante o trabalho

O Coder, Revisor ou Aprovador para **antes** de produzir veredito/trocar o arquivo e
chama o retorno no seu próprio contexto de worker. A fonte em prova pode ter uma
versão anterior do Hermes, não ter o módulo ou não existir mais. Use a raiz e o
Python absolutos do Hermes instalado (passo 4), não a fonte em prova. Se a origem
sumiu, inicie o terminal do worker com a raiz instalada como diretório de trabalho.
Preserve o contexto do worker (`HERMES_HOME`, quadro, cartão, run e lock); não use
`env -i` ou mude de perfil. `-E` impede que um `PYTHONPATH` herdado da fonte redirecione
o import, e a mudança de diretório fica só no subshell:

```sh
(cd "${HERMES_INSTALLED_ROOT:?raiz instalada do Hermes}" &&
 "${HERMES_PYTHON:?Python do Hermes instalado}" -EsB -m hermes_cli.kanban_scv_environment return 'A geração verificada deixou de ser legível')
```

O retorno valida o dono e o run em execução. Fecha só o run como `dependency_wait`,
preserva papel e etapa (`ready` ou `review`) e não consome falha, volta nem devolução.
Use a preparação já indicada em `SCV stage waiting for CASE`. Não classifique defeito
de código como falta de ambiente: se o teste pôde rodar e o candidato falhou, os
vereditos e contadores técnicos continuam normais. CASE não pode reemitir para o
mesmo estado mensurado que foi devolvido; corrija a condição e execute o teste de novo.

## Limites da confiança e prova local

O quadro SQLite e a sessão do CASE são a fronteira de autoridade local. A trava não
protege contra um processo com acesso direto de escrita ao SQLite ou aos arquivos do
CASE, nem aplica sandbox ao agente inteiro. A conferência final fica imediatamente
antes do `Popen` sob a trava de escrita do quadro; não mantém a fonte imutável depois
disso. Não deixe outro escritor na área medida. A implementação recusa plataforma
sem o backend de isolamento disponível. Confira o custo de leitura de gerações
muito grandes antes de autorizar essas áreas.

Para reproduzir os testes deste patch, use a preparação Python e as opções de
`PROVA.md` da cadeia, numa cópia **do seu papel**, com temporários irmãos da fonte.
No macOS, o pytest comum do sync não precisa de `SCV_PROOF_NODE` nem de
`SCV_PROOF_OUTER`. A fixture procura o Node em entradas absolutas do `PATH`, copia
apenas o executável para o temporário do pytest e verifica a assinatura oficial
Node.js Foundation com `codesign` antes de executá-lo. Confere Node 22 ou superior,
ABI e arquitetura; não instala nada. Com Git e Seatbelt reais, o cenário Portal
carrega dois pacotes de fixture (não são o Desktop em produção) e exige a recusa de
leitura fora das raízes comprovadas, escrita na fonte e rede.

Para selecionar explicitamente um Node local de procedência já conferida, passe
`SCV_PROOF_NODE` com o caminho absoluto para o binário numa pasta própria, sem
outros insumos. Somente para pytest sob o sandbox externo de `PROVA.md`, passe
`SCV_PROOF_OUTER=1`: o macOS não permite aninhar Seatbelt e o Git da Apple tenta
abrir `/dev/null` para leitura/escrita. Não abra exceções no sandbox externo. A
matriz usa o sandbox herdado para o runner real e uma fronteira Git de fixture.
Para a contraprova, rode o caso
`test_t_d86f96a8_mismatch_starts_nothing_then_a_single_concurrent_claim` com o mesmo
Python e diretórios descartáveis, `SCV_PROOF_OUTER=0`, sem Seatbelt externo. Nenhuma
das provas parte um agente SCV real ou roda Desktop.
