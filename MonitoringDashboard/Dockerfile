# UI-D2/UI-D3: static files served by nginx (no build step, UI-D1)
FROM nginx:1.27-alpine

COPY index.html app.js styles.css config.js /usr/share/nginx/html/

# UI-D4: on start, the nginx image runs envsubst on /etc/nginx/templates/*.template and writes the result to
# NGINX_ENVSUBST_OUTPUT_DIR, so config.js is regenerated from the env variables below (docker-compose.yml can override them)
COPY config.js.template /etc/nginx/templates/config.js.template
ENV NGINX_ENVSUBST_OUTPUT_DIR=/usr/share/nginx/html \
    DASHBOARD_WS_URL=ws://localhost:9000/ws/readings \
    DASHBOARD_MAX_ENTRIES=200

EXPOSE 80
