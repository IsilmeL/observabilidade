# Análise estática da v1.0.0 no SonarQube Cloud (passo P3).
# Executado em 01/12/2026, em uma git worktree da tag v1.0.0 (commit 41903e5),
# criada fora do repositório porque a main já tinha commits de documentação depois da tag.
# Nenhum arquivo foi adicionado ao repositório para a análise.
#
#   git worktree add --detach <scratchpad>/v1.0.0 v1.0.0
#   cd <scratchpad>/v1.0.0
#   git describe --exact-match HEAD        # -> v1.0.0
#   npm ci --ignore-scripts                # dependências, para a análise TypeScript com tipos
#   set -a; . <repo>/.env; set +a          # carrega SONAR_TOKEN sem imprimi-lo
#
# Perfil de qualidade usado na análise oficial: "Sonar way extended" (ts e js).
# Comando exato (token substituído por $SONAR_TOKEN):

npx --yes @sonar/scan \
  -Dsonar.host.url=https://sonarcloud.io \
  -Dsonar.organization=isilmel \
  -Dsonar.projectKey=IsilmeL_observabilidade \
  -Dsonar.projectName=observabilidade \
  -Dsonar.projectVersion=1.0.0 \
  -Dsonar.sources=packages,services \
  '-Dsonar.exclusions=**/node_modules/**,**/dist/**,**/coverage/**,**/*.test.ts,**/*.test.tsx,**/*.tsbuildinfo' \
  -Dsonar.sourceEncoding=UTF-8 \
  -Dsonar.token="$SONAR_TOKEN"
