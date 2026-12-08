FROM node:22-alpine
RUN apk add --no-cache python3 make g++
WORKDIR /app
COPY package.json ./
RUN npm install
COPY . .
RUN npm run typecheck && npm run build
ENV NODE_ENV=production
EXPOSE 3000
CMD ["npm", "start"]