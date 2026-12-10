import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "MNB Veritas | Forensic Regulatory & Gazette Verification Terminal",
  description:
    "Not a Score. The Source. Evidence-gated multi-model AI verification & anti-hallucination middleware.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link
          href="https://fonts.googleapis.com/css2?family=Lato:wght@400;700;900&family=Manrope:wght@400;500;600;700&family=Source+Code+Pro:wght@400;500;600&display=swap"
          rel="stylesheet"
        />
        <script
          dangerouslySetInnerHTML={{
            __html: `
              (function() {
                function isExtensionError(event) {
                  var file = (event && event.filename) || '';
                  var msg = (event && event.message) || '';
                  var err = event && event.error;
                  var stack = (err && err.stack) || '';
                  if (file.indexOf('chrome-extension://') !== -1 || stack.indexOf('chrome-extension://') !== -1 || msg.indexOf('M_ID') !== -1 || msg.indexOf('bis_skin_checked') !== -1) {
                    return true;
                  }
                  if (event && event.reason) {
                    var rStack = (event.reason && event.reason.stack) || '';
                    var rMsg = (event.reason && event.reason.message) || '';
                    if (rStack.indexOf('chrome-extension://') !== -1 || rMsg.indexOf('M_ID') !== -1) {
                      return true;
                    }
                  }
                  return false;
                }

                if (typeof window !== 'undefined' && console && console.error) {
                  var origError = console.error;
                  console.error = function() {
                    var args = Array.prototype.slice.call(arguments);
                    var joined = args.map(function(a) { return String(a || ''); }).join(' ');
                    if (
                      joined.indexOf('chrome-extension://') !== -1 ||
                      joined.indexOf('M_ID') !== -1 ||
                      joined.indexOf('bis_skin_checked') !== -1 ||
                      joined.indexOf('hydration-mismatch') !== -1
                    ) {
                      return;
                    }
                    origError.apply(console, arguments);
                  };
                }

                window.addEventListener('error', function(e) {
                  if (isExtensionError(e)) {
                    e.preventDefault();
                    e.stopImmediatePropagation();
                    return true;
                  }
                }, true);

                window.addEventListener('unhandledrejection', function(e) {
                  if (isExtensionError(e)) {
                    e.preventDefault();
                    e.stopImmediatePropagation();
                  }
                }, true);
              })();
            `,
          }}
        />
      </head>
      <body
        suppressHydrationWarning
        className="min-h-screen bg-[#F8FAFC] text-[#0F172A] font-sans antialiased selection:bg-[#E0F2FE] selection:text-[#075985]"
      >
        {children}
      </body>
    </html>
  );
}
