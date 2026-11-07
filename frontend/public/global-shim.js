// Some dependencies still read `global`. Kept as a same-origin file (not an
// inline <script>) so the build's CSP can say script-src 'self'.
window.global = window;
