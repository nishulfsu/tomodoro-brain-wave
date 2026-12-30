# syntax=docker/dockerfile:1

# Tomodoro — Brainwave Edition: zero-build static PWA served by nginx.
# There is no build step; the image ships the static files as-is.
FROM nginx:alpine

# Site configuration with explicit MIME types for ES modules (.js/.mjs)
# and the web app manifest (.webmanifest), plus cache policy and fallback.
COPY nginx.conf /etc/nginx/conf.d/default.conf

# Static application assets only (no sources, tests, or tooling).
# LICENSE.md ships with the image for MIT compliance.
COPY index.html site.webmanifest sw.js LICENSE.md /usr/share/nginx/html/
COPY css/ /usr/share/nginx/html/css/
COPY js/ /usr/share/nginx/html/js/
COPY icons/ /usr/share/nginx/html/icons/

EXPOSE 80

HEALTHCHECK --interval=30s --timeout=3s --retries=3 \
	CMD wget -q --spider http://127.0.0.1/ || exit 1
