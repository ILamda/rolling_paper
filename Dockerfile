FROM node:22-alpine
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY . .
ENV PORT=3000 DB_FILE=/data/rolling-paper.db COOKIE_SECURE=1
VOLUME /data
EXPOSE 3000
CMD ["npm", "start"]
