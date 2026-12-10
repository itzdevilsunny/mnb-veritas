import type { Metadata } from "next";
import { Lato, Manrope, Source_Code_Pro } from "next/font/google";
import "./globals.css";

const lato = Lato({
  subsets: ["latin"],
  weight: ["400", "700", "900"],
  variable: "--font-lato",
  display: "swap",
});

const manrope = Manrope({
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
  variable: "--font-manrope",
  display: "swap",
});

const sourceCodePro = Source_Code_Pro({
  subsets: ["latin"],
  weight: ["400", "500", "600"],
  variable: "--font-source-code-pro",
  display: "swap",
});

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
    <html
      lang="en"
      className={`${lato.variable} ${manrope.variable} ${sourceCodePro.variable}`}
      suppressHydrationWarning
    >
      <head>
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
