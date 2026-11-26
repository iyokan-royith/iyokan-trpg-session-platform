FROM node:26-bookworm-slim
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
# tsx and all production dependencies are needed by the package's real `npm start` script.
RUN npm ci --omit=dev && npm cache clean --force
COPY src ./src
COPY spec ./spec
COPY clients/standalone/index.html ./clients/standalone/index.html
USER node
EXPOSE 8787
CMD ["npm", "start"]
