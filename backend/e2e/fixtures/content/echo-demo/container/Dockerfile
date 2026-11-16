FROM node:22-alpine
RUN apk add --no-cache openssl \
    && openssl req -x509 -newkey rsa:2048 -nodes -days 3650 -subj /CN=echo -keyout /tls.key -out /tls.crt
COPY server.js /server.js
CMD ["node", "/server.js"]
