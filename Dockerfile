FROM node:24-alpine
WORKDIR /app
COPY package.json server.mjs ./
COPY db ./db
COPY public ./public
ENV HOST=0.0.0.0 PORT=8000 DATABASE_PATH=/data/attendance.sqlite
EXPOSE 8000
CMD ["node", "server.mjs"]
