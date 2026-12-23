FROM node:22-alpine
WORKDIR /app
COPY package.json server.js data.js index.html styles.css app.js ./
COPY lib ./lib
COPY config.example.json ./config.example.json
ENV PORT=3000
EXPOSE 3000
CMD ["node", "server.js"]
