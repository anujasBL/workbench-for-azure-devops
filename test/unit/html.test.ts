import * as assert from 'assert';
import { escapeHtml, sanitizeHtml } from '../../src/util/html';

describe('html', () => {
  it('escapes text', () => {
    assert.strictEqual(escapeHtml(`<a href="x">'&'</a>`), '&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;');
  });

  describe('sanitizeHtml', () => {
    it('keeps ordinary formatting', () => {
      const html = '<p>Hello <b>world</b> <a href="https://dev.azure.com/x">link</a></p><ul><li>one</li></ul>';
      assert.strictEqual(sanitizeHtml(html), html);
    });

    it('removes scripts, styles, frames and SVG with their content', () => {
      assert.strictEqual(sanitizeHtml('a<script>alert(1)</script>b'), 'ab');
      assert.strictEqual(sanitizeHtml('a<STYLE>body{}</STYLE>b'), 'ab');
      assert.strictEqual(sanitizeHtml('a<iframe src="https://evil"></iframe>b'), 'ab');
      assert.strictEqual(sanitizeHtml('a<svg><script>x</script></svg>b'), 'ab');
    });

    it('removes nested and malformed dangerous tags', () => {
      assert.ok(!/<script/i.test(sanitizeHtml('<scr<script>ipt>alert(1)</script>')));
      assert.ok(!/<script/i.test(sanitizeHtml('<scr<script>ipt>alert(1)</scr</script>ipt>')));
      assert.strictEqual(sanitizeHtml('<form action="x"><input name="a"></form>'), '');
    });

    it('strips event handlers and inline styles, including slash-separated attributes', () => {
      assert.strictEqual(sanitizeHtml('<img src="https://x/y.png" onerror="alert(1)">'), '<img src="https://x/y.png" />');
      assert.strictEqual(sanitizeHtml("<div onclick='x()' style='color:red'>t</div>"), '<div>t</div>');
      // Parsed as one unquoted src value, as browsers do: there is no onerror attribute.
      assert.ok(!/\sonerror\s*=/i.test(sanitizeHtml('<img/src=x/onerror=alert(1)>')));
      assert.ok(!/\sonerror\s*=/i.test(sanitizeHtml('<img src=x onerror=alert(1)>')));
    });

    it('drops attributes the webview script could act on', () => {
      assert.strictEqual(
        sanitizeHtml('<a href="#" data-action="vote" data-vote="10" id="new-comment" class="primary">See screenshot</a>'),
        '<a href="#">See screenshot</a>',
      );
      assert.strictEqual(sanitizeHtml('<data id="new-comment" value="LGTM">x</data>'), 'x');
      assert.strictEqual(sanitizeHtml('<textarea id="new-comment">LGTM, ship it</textarea>'), '');
    });

    it('allows only http, https and mailto links', () => {
      assert.strictEqual(sanitizeHtml('<a href="javascript:alert(1)">x</a>'), '<a>x</a>');
      assert.strictEqual(sanitizeHtml('<a href=" JaVaScRiPt:alert(1)">x</a>'), '<a>x</a>');
      assert.strictEqual(sanitizeHtml('<a href="c&#111;mmand:workbench.action.quit">x</a>'), '<a>x</a>');
      assert.strictEqual(sanitizeHtml('<a/href="command:x">x</a>'), '<a>x</a>');
      assert.strictEqual(sanitizeHtml('<a href="file:///etc/passwd">x</a>'), '<a>x</a>');
      assert.strictEqual(sanitizeHtml('<a href="vscode://ms-vscode.x/do">x</a>'), '<a>x</a>');
      assert.strictEqual(sanitizeHtml('<a href="mailto:a@b.c">x</a>'), '<a href="mailto:a@b.c">x</a>');
    });

    it('allows raster data images but not SVG data images', () => {
      const png = '<img src="data:image/png;base64,iVBORw0KGgo=" />';
      assert.strictEqual(sanitizeHtml(png), png);
      assert.strictEqual(sanitizeHtml('<img src="data:image/svg+xml;base64,AAAA">'), '<img />');
      assert.strictEqual(sanitizeHtml('<img src="http://x/y.png">'), '<img />');
    });

    it('removes comments that could hide markup', () => {
      assert.strictEqual(sanitizeHtml('a<!-- <script>x</script> -->b'), 'ab');
    });
  });
});
