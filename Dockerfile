FROM node:24-slim AS compilar
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts
COPY . .
RUN npm run build && npm prune --omit=dev --ignore-scripts

FROM node:24-slim
WORKDIR /app
COPY --from=compilar /app/package.json ./
COPY --from=compilar /app/node_modules ./node_modules
COPY --from=compilar /app/dist ./dist
ENV NODE_ENV=production TSUNDOKU_HOST=0.0.0.0 TSUNDOKU_DATOS=/datos TSUNDOKU_DIGITALES=/digitales
EXPOSE 4321
# Si el contenedor arranca antes que la red (p. ej. al encender el equipo), Docker le
# copia un /etc/resolv.conf vacío y no hay DNS. Se sale para que Docker lo reinicie
# con uno nuevo, en vez de quedarse sin poder llegar a Claude ni a las portadas.
CMD ["sh", "-c", "grep -q '^nameserver' /etc/resolv.conf || { echo 'Aún no hay DNS; reintentando…'; sleep 5; exit 1; }; exec node dist/index.js"]
