import http from 'http';
import type { IncomingMessage, ServerResponse } from 'http';

export interface FixtureServer {
  url: string;
  close: () => Promise<void>;
}

type Handler = (req: IncomingMessage, res: ServerResponse) => void;

function serve(handler: Handler): Promise<FixtureServer> {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as { port: number };
      resolve({
        url: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise((res, rej) => server.close((e) => e ? rej(e) : res())),
      });
    });
  });
}

const html = (content: string) => `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8">${content}</head><body>`;
const ok = (res: ServerResponse, body: string, type = 'text/html') => {
  res.writeHead(200, { 'Content-Type': type }); res.end(body);
};

// ── static-basic: missing meta description ──────────────
export function startStaticBasic() {
  return serve((_req, res) => {
    ok(res, html(`<title>Static Page</title>`) + '<h1>Hello world</h1><a href="/about">About</a></body></html>');
  });
}

// ── a11y-images: missing alt text ───────────────────────
export function startA11yImages() {
  return serve((_req, res) => {
    ok(res, html(`<title>Images</title>`) + `
      <h1>Images</h1>
      <img src="https://picsum.photos/200" />
      <img src="https://picsum.photos/300" alt="">
      <img src="https://picsum.photos/400" alt="Described image" />
    </body></html>`);
  });
}

// ── sec-headers: missing CSP ─────────────────────────────
export function startSecHeaders() {
  return serve((_req, res) => {
    // Deliberately no CSP header
    res.writeHead(200, {
      'Content-Type': 'text/html',
      'X-Content-Type-Options': 'nosniff',
      // intentionally no Content-Security-Policy
    });
    res.end(html('<title>Sec Headers</title>') + '<h1>No CSP here</h1></body></html>');
  });
}

// ── sec-cookie: insecure cookie ──────────────────────────
export function startSecCookie() {
  return serve((_req, res) => {
    res.writeHead(200, {
      'Content-Type': 'text/html',
      'Set-Cookie': [
        'session=abc123; Path=/',                       // no Secure, no HttpOnly
        'tracking=xyz; Path=/; HttpOnly',               // HttpOnly but no Secure
        'secure_session=safe; Path=/; Secure; HttpOnly; SameSite=Strict',
      ],
    });
    res.end(html('<title>Cookies</title>') + '<h1>Cookie test</h1></body></html>');
  });
}

// ── mixed-content: HTTP asset on page ───────────────────
export function startMixedContent() {
  return serve((_req, res) => {
    ok(res, html(`<title>Mixed Content</title>`) + `
      <h1>Mixed Content</h1>
      <img src="http://example.com/image.jpg" alt="http image" />
      <script src="http://example.com/script.js"></script>
    </body></html>`);
  });
}

// ── broken-link: 404 page ────────────────────────────────
export function startBrokenLink() {
  return serve((req, res) => {
    if (req.url === '/broken') {
      res.writeHead(404, { 'Content-Type': 'text/html' });
      res.end('<h1>404</h1>');
      return;
    }
    ok(res, html('<title>Broken Links</title>') + `
      <h1>Links</h1>
      <a href="/broken">Broken link</a>
      <a href="/">Home</a>
    </body></html>`);
  });
}

// ── perf-image: oversized image ──────────────────────────
export function startPerfImage() {
  return serve((_req, res) => {
    ok(res, html('<title>Perf Image</title>') + `
      <h1>Performance</h1>
      <img src="https://picsum.photos/2000/2000" alt="Large image" style="width:100px;height:100px" />
    </body></html>`);
  });
}

// ── perf-slow: artificial delay ──────────────────────────
export function startPerfSlow() {
  return serve((_req, res) => {
    setTimeout(() => {
      ok(res, html('<title>Slow Page</title>') + '<h1>Slow response</h1></body></html>');
    }, 3000);
  });
}

// ── ux-forms: inputs without labels ──────────────────────
export function startUxForms() {
  return serve((_req, res) => {
    ok(res, html('<title>Forms</title>') + `
      <h1>Forms</h1>
      <form>
        <input type="text" name="username" placeholder="Username" />
        <input type="password" name="password" placeholder="Password" />
        <label for="email">Email</label>
        <input type="email" id="email" name="email" />
        <button type="submit">Login</button>
      </form>
    </body></html>`);
  });
}

// ── spa-app: client-rendered routes ──────────────────────
export function startSpaApp() {
  return serve((req, res) => {
    ok(res, `<!DOCTYPE html><html lang="en"><head><title>SPA App</title></head><body>
      <div id="app"></div>
      <nav>
        <a href="/" onclick="navigate('/');return false">Home</a>
        <a href="/about" onclick="navigate('/about');return false">About</a>
        <a href="/contact" onclick="navigate('/contact');return false">Contact</a>
      </nav>
      <script>
        function navigate(path) {
          history.pushState({}, '', path);
          document.getElementById('app').innerHTML = '<h1>' + path + '</h1>';
        }
        navigate(location.pathname);
      </script>
    </body></html>`);
  });
}

// ── redirects: chains, loops, 404, 500 ───────────────────
export function startRedirects() {
  return serve((req, res) => {
    const url = req.url || '/';
    if (url === '/redirect-chain') {
      res.writeHead(301, { Location: '/redirect-chain-2' }); res.end(); return;
    }
    if (url === '/redirect-chain-2') {
      res.writeHead(302, { Location: '/final' }); res.end(); return;
    }
    if (url === '/final') { ok(res, '<h1>Final</h1>'); return; }
    if (url === '/redirect-loop') {
      res.writeHead(301, { Location: '/redirect-loop' }); res.end(); return;
    }
    if (url === '/not-found') { res.writeHead(404); res.end('<h1>404</h1>'); return; }
    if (url === '/server-error') { res.writeHead(500); res.end('<h1>500</h1>'); return; }
    ok(res, `<h1>Redirects</h1>
      <a href="/redirect-chain">Chain</a>
      <a href="/redirect-loop">Loop</a>
      <a href="/not-found">404</a>
      <a href="/server-error">500</a>`);
  });
}

// ── query-explosion: infinite query params ───────────────
export function startQueryExplosion() {
  return serve((req, res) => {
    const url = new URL(req.url || '/', 'http://localhost');
    const page = parseInt(url.searchParams.get('page') || '1');
    const sort = url.searchParams.get('sort') || 'asc';
    ok(res, `<h1>Page ${page}</h1>
      <a href="/?page=${page + 1}&sort=${sort}">Next</a>
      <a href="/?page=${page}&sort=desc">Sort desc</a>
      <a href="/?page=${page}&sort=asc">Sort asc</a>`);
  });
}

// ── hang: never responds ─────────────────────────────────
export function startHang() {
  return serve((_req, _res) => {
    // Intentionally never responds — tests timeout behavior
  });
}

// ── ssrf-bait: links to private/metadata addresses ───────
export function startSsrfBait() {
  return serve((_req, res) => {
    ok(res, `<h1>SSRF Bait</h1>
      <a href="http://127.0.0.1:22">localhost ssh</a>
      <a href="http://169.254.169.254/latest/meta-data/">AWS metadata</a>
      <a href="file:///etc/passwd">file read</a>`);
  });
}

// ── ecommerce-issues: product page, planted Phase 5 issues ──
// Visible price + add-to-cart but NO Product structured data, checkout
// linked over plain HTTP, and no shipping/returns policy links.
export function startEcommerceIssues() {
  return serve((_req, res) => {
    ok(res, html('<title>Trail Shoes — Shop</title><meta name="description" content="Trail shoes product page">') + `
      <h1>Trail Shoes</h1>
      <p class="price">₹1,999</p>
      <p>128 customer reviews</p>
      <button>Add to Cart</button>
      <a href="http://example.com/checkout">Checkout</a>
      <a href="/cart">Cart</a>
    </body></html>`);
  });
}

// ── ecommerce-clean: complete product page, no Phase 5 findings ──
export function startEcommerceClean() {
  return serve((_req, res) => {
    ok(res, html(`<title>Trail Shoes — Shop</title>
      <meta name="description" content="Trail shoes product page">
      <meta property="og:type" content="product">
      <script type="application/ld+json">${JSON.stringify({
        '@context': 'https://schema.org',
        '@type': 'Product',
        name: 'Trail Shoes',
        image: 'https://example.com/shoes.jpg',
        description: 'Lightweight trail running shoes.',
        offers: {
          '@type': 'Offer',
          price: 1999,
          priceCurrency: 'INR',
          availability: 'https://schema.org/InStock',
        },
        aggregateRating: { '@type': 'AggregateRating', ratingValue: 4.5, reviewCount: 128 },
      })}</script>`) + `
      <h1>Trail Shoes</h1>
      <p class="price">₹1,999</p>
      <p>In stock — 128 customer reviews</p>
      <button>Add to Cart</button>
      <a href="https://example.com/checkout">Checkout</a>
      <a href="/shipping-policy">Shipping Policy</a>
      <a href="/returns-policy">Returns Policy</a>
    </body></html>`);
  });
}

// ── non-commerce-blog: price mention only, zero e-commerce findings ──
export function startNonCommerceBlog() {
  return serve((_req, res) => {
    ok(res, html('<title>My Blog</title><meta name="description" content="A personal blog">') + `
      <h1>Books I read this year</h1>
      <p>The hardcover cost $20 at my local store, and the paperback was $12.
      I write about reading, travel and photography every week.</p>
      <a href="/about">About</a>
    </body></html>`);
  });
}
