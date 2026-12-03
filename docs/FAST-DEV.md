# Publicação rápida de candidatos em DEV

A operação `fast-dev` no controlador usa o artefato de **DEV apenas** da origem privada, produzido pelo workflow `fast-dev-package.yml` rodado na master. O PR aberto do próprio repositório e o SHA exato precisam continuar válidos; não há aprovação automática de revisão, merge ou liberação em produção. Confirmação literal: `PUBLICAR_TESTE_RAPIDO_DEV`. O procedimento operacional está no [runbook da origem](https://github.com/EwertonMendes/roteiva-web/blob/master/CI-CD.md#teste-rápido-em-dev-não-é-uma-release).

- Build sem credenciais de deploy e artefato de retenção curta. O controlador valida o workflow pelo ID registrado e blob revisado. Valida o pacote e seu digest antes de publicar, novamente em cada ambiente protegido. A origem privada nunca é publicada no repositório controlador.
- Mesmo isolamento e smokes de Worker e Hosting da release regular. O fast deploy não aplica alterações de D1, Firestore ou Storybook. Schema não atualizado bloqueia a operação. Alterações de regras, índices ou controles de deploy precisam de release regular revisada.
- A operação usa a mesma fila do DEV regular. O candidato não tem recibo de release regular, não é promovível e pode ser substituído pelo auto-DEV. Restaure com o pacote regular da master e valide Worker, Hosting e manifesto.
- Alterações no workflow do empacotador rápido precisam de revisão do hash neste repositório. Não reaproveitar o fluxo rápido para PROD. Projeto, token e serviço DEV devem conservar o isolamento definido nos environments.
