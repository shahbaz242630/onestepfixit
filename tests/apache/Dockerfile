# Local/CI Apache used by scripts/test-htaccess.mjs to exercise public/.htaccess
# for real. Hostinger runs LiteSpeed (Apache-compatible .htaccess); this is the
# closest reproducible stand-in. Image pinned by digest (multi-arch index).
FROM httpd:2.4@sha256:717a057a455649a2f2717013aeb9e20afbf89fb4e588d3b5cd63aa2c8f7e6f3f

# Modules Hostinger has enabled: rewrite, headers, deflate, expires, ssl.
RUN sed -i \
      -e 's/^#\(LoadModule rewrite_module\)/\1/' \
      -e 's/^#\(LoadModule deflate_module\)/\1/' \
      -e 's/^#\(LoadModule expires_module\)/\1/' \
      -e 's/^#\(LoadModule ssl_module\)/\1/' \
      -e 's/^#\(LoadModule socache_shmcb_module\)/\1/' \
      conf/httpd.conf \
 && echo 'Include conf/extra/site-test.conf' >> conf/httpd.conf \
 && openssl req -x509 -newkey rsa:2048 -nodes -days 3650 -subj '/CN=onestepfixit.ae' \
      -addext 'subjectAltName=DNS:onestepfixit.ae,DNS:www.onestepfixit.ae,DNS:onestepfixit.com,DNS:www.onestepfixit.com' \
      -keyout conf/test.key -out conf/test.crt 2>/dev/null

COPY site-test.conf conf/extra/site-test.conf
