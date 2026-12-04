import Link from 'next/link';

export const metadata = { title: 'Privacy Policy · Zara Pex' };

export default function Privacy() {
  return (
    <div className="doc">
      <Link href="/" className="back">← Back to chat</Link>
      <h1>Privacy Policy</h1>
      <p className="updated">Last updated: 4 December 2026</p>

      <p>Zara Pex is a chat assistant that can answer questions, research the web, make plans, draft emails and generate images. This policy explains, in plain terms, what happens to the things you type.</p>

      <h2>What we process</h2>
      <ul>
        <li><strong>Your messages &amp; prompts.</strong> When you send a message, it is sent to our AI model provider (<a href="https://www.nvidia.com/" target="_blank" rel="noopener noreferrer">NVIDIA</a>) to generate a reply. We do not use your messages to train our own models.</li>
        <li><strong>Research queries.</strong> In Research mode, your question is turned into search queries that are sent to public search engines (DuckDuckGo, Bing, Wikipedia), and a few of the resulting public web pages are fetched and read to write a cited answer.</li>
        <li><strong>Images.</strong> In Image mode, your prompt is sent to the image model to generate a picture.</li>
      </ul>

      <h2>What we store</h2>
      <ul>
        <li><strong>Your conversations stay in your browser.</strong> Chat history and your theme choice are saved only in your own browser (local storage) on this device. They are not uploaded to or stored on our servers.</li>
        <li>You can delete any conversation from the sidebar, or clear everything by clearing your browser’s site data.</li>
        <li>There are <strong>no accounts, no sign-in, and no advertising or analytics trackers.</strong></li>
      </ul>

      <h2>Email drafting</h2>
      <p>Mail mode only <strong>drafts</strong> text for you to copy. Zara Pex does not connect to any email account and never sends email on your behalf.</p>

      <h2>Third parties</h2>
      <p>To work, Zara Pex relies on NVIDIA (AI model &amp; image generation) and public search engines. Your prompts and queries reach these services as described above, and their own privacy terms apply to that processing. Please don’t share passwords, payment details, or other sensitive personal information in your messages.</p>

      <h2>Children</h2>
      <p>Zara Pex is not directed to children under 13, and we do not knowingly collect their information.</p>

      <h2>Changes</h2>
      <p>We may update this policy as the app evolves. Material changes will be reflected by the “last updated” date above.</p>

      <h2>Contact</h2>
      <p className="muted">Questions about this policy can be directed to the operator of this instance of Zara Pex.</p>
    </div>
  );
}
