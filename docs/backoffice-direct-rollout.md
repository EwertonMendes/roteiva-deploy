# Backoffice: release sem artefatos do GitHub

O repositório privado mantém testes e builds no runner local. O controlador aceita
somente um SHA de origem verificado e uma execução bem-sucedida do workflow
privado aprovado. O controlador obtém o código por um token somente leitura e
faz o build com a imagem Node fixada por digest, sem credenciais Cloudflare no
container. A instalação usa apenas os pacotes travados por URL/integridade no
registry npm oficial, sem scripts. Testes e build rodam sem rede. Arquivos
privados ficam em diretórios temporários do job; nenhum artefato é enviado ao
GitHub, nenhum resultado do build de origem é impresso no log público.

## Ativação em DEV (não automática por padrão)

1. Integrar o controlador depois de revisar os checks e confirmar a proteção
   dos ambientes já existentes. O cron do modo direto fica inativo enquanto a
   variável BACKOFFICE_DIRECT_AUTO_DEV estiver ausente ou diferente de true.
   O controlador antigo permanece como fallback temporário.
2. No workflow Backoffice | Direct release, usar `verify` com alvo `dev`, SHA e
   run bem-sucedido do PR privado de CI, e o número do PR. Esse modo compila e
   verifica o pacote privado sem credenciais Cloudflare e sem publicar.
3. Após aprovar a transição e preservar a homologação em andamento, integrar o
   PR de CI privado. Confirmar sucesso do push de master sem upload. O dono
   pode executar `publish-dev` com alvo `dev`, o SHA de master, run bem-sucedido
   e a confirmação `PUBLICAR BACKOFFICE DEV`. Conferir lista e ficha de Equipes
   e ausência de regressão em Usuários no Chrome autenticado. Guardar o SHA,
   digest, versão ativa e versão anterior do Worker. Somente depois habilitar a
   variável do cron, se for desejado. Desabilitar a variável pausa o automático.
4. PROD continua manual: confirmação de publicação, atestado do dono em DEV
   para o SHA e proteção do ambiente já existente. A reconstrução para PROD
   deve ter o mesmo digest de conteúdo do Worker e dos assets em DEV. Nenhum
   PR aberto pode chegar a PROD. Fazer a aprovação real só em uma entrega
   separadamente autorizada.

## Cloudflare e Firebase upstream

O Backoffice publica somente o Worker Cloudflare da fachada. Por ambiente,
mantém a verificação do Worker central ativo, ponto de entrada RoteivaAdmin,
D1, identidade do Cloudflare Access, projeto Firebase correspondente e
existência do segredo de leitura, sem expor seu valor. Não altera Firebase
Hosting, regras nem faturamento. Mudanças no central/Firebase que afetem o
Backoffice devem ser publicadas e validadas pelo fluxo do Roteiva Web primeiro;
quando necessário, fornecer o UUID do central revisto à publicação da fachada.
Mudanças de conta, projeto, identidade ou binding dos ambientes exigem revisão
dos checks do controlador. O verificador não troca ou mascara um destino errado.

O controlador permite intencionalmente apenas fingerprints revisados do trio
`package.json`, `package-lock.json`, `wrangler.jsonc`. Quando qualquer um mudar,
revisar o diff e a origem dos pacotes e atualizar o fingerprint em
`prepare-backoffice-direct.mjs` no mesmo lote de revisão, antes do merge privado.
O fingerprint é SHA-256 do JSON compacto da lista de pares
`[nome-do-arquivo, SHA-256-dos-bytes]` ordenada com `localeCompare`; não é hash
do commit. Se o workflow de CI privado mudar, aprovar separadamente o blob
Git correspondente em `DIRECT_CI_BLOBS` no controlador. A rejeição é explícita;
não ignorar checks para "corrigir" uma mudança de infra.

## Rollback sem cota

Guarde a versão ativa anterior de DEV ou PROD registrada no resumo do
controlador. Pause o modo automático DEV para ele não reaplicar o candidato.
Em incidente, com autorização do ambiente, retorne a versão anterior do mesmo
Worker pelo histórico de versões da Cloudflare, sem reconstruir nem baixar
pacote do GitHub. Preserve conta, domínio, rotas e Access; confira a versão
ativa, o desafio sem sessão e o acesso autenticado antes de reativar a
automação. O publicador de PROD já tenta restaurar a versão anterior em falha
de pós-verificação e se recusa a sobrescrever alteração concorrente. O DEV já
fecha a exposição se não conseguir comprovar a segurança após publicação.
