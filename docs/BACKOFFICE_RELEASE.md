# Roteiva Backoffice — provisionamento e CI/CD

Estado inicial homologado em 29/11/2026: DEV e PROD online, mesmo SHA d760e3d7274703c88008b7e417dbe8bc160115d5. A publicação inicial foi o run 46317549541. Login Google autorizado e negativa de outra conta confirmados pelo proprietário.

## Arquitetura e isolamento

| Recurso | DEV | PROD |
|---|---|---|
| Cloudflare account | Roteiva DEV | Roteiva PROD |
| Fachada Worker | roteiva-backoffice-dev | roteiva-backoffice-prod |
| Host | roteiva-backoffice-dev.roteiva-dev.workers.dev | backoffice.roteiva.com |
| RPC privado | roteiva-api-dev / RoteivaAdmin | roteiva-api-prod / RoteivaAdmin |
| D1 central | roteiva-drive-dev | roteiva-drive-prod |
| Firebase central | roteiva-web-dev | roteiva-web-prod |
| Cloudflare Access | aplicação/Google/issuer DEV | aplicação/Google/issuer PROD |

A fachada serve assets e API de leitura, autentica o host exato e JWT antes de qualquer recurso. Não há conexão direta do navegador ao D1 ou Firebase administrativo. O central valida novamente ambiente, assinatura RS256, issuer, audience, e-mail e identidade do banco, usa reader Firebase dedicado e limita requisições. O Backoffice não provisiona nem migra D1 e não escreve usuários nesta entrega. Mudanças de schema/backend passam pelo pipeline Web; aplicar primeiro em DEV, homologar e depois PROD. Sem novos planos pagos.

## Credenciais e ambientes do controlador

- backoffice-source-read: master, sem aprovação; BACKOFFICE_SOURCE_READ_TOKEN (fine-grained apenas repo privado, Contents, Actions e Pull requests Read).
- backoffice-cloudflare-development: master, sem Required reviewers (ajuste administrativo único); BACKOFFICE_SOURCE_READ_TOKEN e CLOUDFLARE_API_TOKEN dedicado DEV: Workers Scripts Edit, Account Settings Read, Access Apps/Policies Read e Access Organizations/IdP/Groups Read. Não conceder credenciais PROD.
- backoffice-cloudflare-production: somente master, Required reviewers proprietário; mesmos nomes de secrets, valores distintos. Token dedicado PROD inclui Workers Scripts Edit, Account Settings Read, Access Apps/Policies Read, Access Organizations/IdP/Groups Read; zona roteiva.com apenas Zone Read, DNS Read, Workers Routes Read. Variáveis protegidas BACKOFFICE_PROD_ACCESS_ISSUER, BACKOFFICE_PROD_ACCESS_AUDIENCE, BACKOFFICE_PROD_ACCESS_APP_ID e BACKOFFICE_PROD_GOOGLE_ID. Não alterar Access por pipeline.
- Central: BACKOFFICE_FIREBASE_READER_CREDENTIALS_JSON dedicado por ambiente, read-only Firebase Auth get e Firestore get. Nunca colocar segredo no frontend ou no runner pessoal.
- Não usar os tokens Web no Backoffice; renovar antes do vencimento, testar por preflight, substituir somente secret correto e revogar credencial antiga após validação.
- As antigas variáveis BACKOFFICE_DEV_CENTRAL_VERSION e BACKOFFICE_PROD_CENTRAL_VERSION podem ser removidas: o pipeline fixa o UUID ativo após validar identidade/bindings e reconfirma estabilidade. Overrides explícitos opcionais dev_central_version/prod_central_version permitem exigir UUID revisado quando houver alteração coordenada. A verificação de versão/bindings não substitui revisão do código central no Web.

Access: allowlist de e-mail exato, apenas Google, PKCE, cookie HttpOnly, sessões DEV e PROD de 24h (decisão e homologação do proprietário); issuers e audiences distintos. MFA adicional Cloudflare desabilitado por decisão do proprietário; MFA Google não alterado. Reavaliar antes de liberar mutações administrativas. DEV só expõe o hostname protegido workers.dev; PROD só o Custom Domain; previews desabilitados nos dois. Logs de invocação com query string redigida, tracing 1%; monitorar volume/cotas; não registrar JWT, credenciais ou dados de usuário.

## Fluxo diário

1. PR no roteiva-backoffice: CI privada sem segredos, testes, tipos, build, dry-run Wrangler e manifesto. Push na master após merge autorizado gera ambos os artefatos da mesma execução.
2. Controlador publicamente auditável executa auto_dev a cada 15 minutos (cron GitHub pode atrasar), sem token de dispatch na aplicação. Descobre somente o push bem-sucedido da master atual, valida proprietário/PR/repositório, workflow CI pinado, job e artifact ID/digest. Se o Worker DEV já serve o SHA, ID e digest, não republica. Se CI ainda está rodando ou falhou, mantém versão anterior. Execução manual auto-dev, target dev, sem SHA/run ID, permite antecipar a checagem.
3. Se novo artefato: baixa ZIP privado limitado a 50 MB, verifica SHA-256/manifesto/fingerprints e extrai somente arquivos permitidos; instala apenas ferramentas pinadas do controlador. Publica DEV automaticamente, valida backend/Access e smoke sem autenticação. Pós-falha desabilita URL DEV; investigar e usar publish-dev explícito após correção. Sem PR deploy automático, PR manual DEV continua disponível para proprietário.
4. Homologar login, listagem/detalhes, logout e bloqueio de conta não autorizada; anotar SHA. PROD: executar Backoffice | Release com operation=publish-prod, target=prod, release_sha da master, run_id da CI, confirmation=PUBLICAR BACKOFFICE PROD e dev_acceptance=HOMOLOGADO DEV <SHA>. O proprietário atesta o teste e aprova exclusivamente environment PROD. O controlador compara ambos os artefatos e verifica DEV ativo (SHA/ID/digest e RPC). Após aprovação, reverifica origem e digests. Não publicar PROD por schedule, PR ou sem aprovação.
5. Após publicação, conferir login e consulta autenticada em PROD e logs; se falhar funcionalmente, investigar e reverter pelo processo abaixo.

## PROD recorrente e recuperação

Primeira publicação exige ausência de domínio/DNS, valida dez leituras de infraestrutura, identidade central e Access; publica Worker com URLs alternativas fechadas, anexa hostname e confirma desafios Access na raiz, API e asset. Se postflight falha, remove somente hostname recém-anexado. Em update, exige domínio existente exato, DNS proxied, nenhuma rota alternativa e uma única versão ativa. Captura versão anterior, valida bindings/Access, faz upload de versão imutável via Wrangler versions upload (sem triggers deploy), verifica bindings antes de ativar, troca 100% via Workers Deployments API e verifica domínio/Access/central/versão novamente. Em falha de ativação/postflight tenta restaurar 100% da versão anterior, sem force e sem remover o domínio existente, verificando estado. Se outra publicação interferir ou rollback falhar, termina com erro explícito; não sobrescrever versão de terceiro. Em incidente, suspender releases, usar Cloudflare Deployments para restaurar versão revisada anterior com aprovação do proprietário e confirmar Access, domain e consultas. Rollback de fachada não reverte dados, D1, Firebase ou backend central; compatibilidade deve ser preservada. Nunca desligar Access. Uma mudança incompatível exige release coordenado. Versões antigas podem expirar; usar GitHub Revert PR + CI + promoção normal se necessário.

## Revisão independente e troubleshooting

A CI privada fixa workflows e package/lock/wrangler por fingerprints; mudança nesses controles exige PR separada no controlador, comparação dos arquivos e allowlist exata (nunca wildcard). O controlador mantém apenas metadados públicos; nenhum arquivo privado ou token nos logs. A concorrência serializa publicações Backoffice, incluindo PROD aguardando revisão. Não confundir sucesso de smoke Access com homologação autenticada. Se HTTP 403, verificar permissões do token dedicado sem ampliar demais; os dez probes de PROD indicam endpoint negado. Se artefato expirou, reexecutar CI do SHA master e homologar o novo artefato. Em caso de drift de central, verificar Web antes de repetir. A documentação do app está em roteiva-backoffice/docs/CI-CD.md.

Referências oficiais: https://developers.cloudflare.com/workers/versions-and-deployments/ ; https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/ ; https://developers.cloudflare.com/workers/wrangler/commands/workers/ .
