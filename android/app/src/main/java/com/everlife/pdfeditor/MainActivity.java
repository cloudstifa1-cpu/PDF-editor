package com.everlife.pdfeditor;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ContentValues;
import android.content.Intent;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.graphics.ImageDecoder;
import android.hardware.biometrics.BiometricManager;
import android.hardware.biometrics.BiometricPrompt;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.CancellationSignal;
import android.os.ParcelFileDescriptor;
import android.print.PageRange;
import android.print.PrintAttributes;
import android.print.PrintDocumentAdapter;
import android.print.PrintDocumentInfo;
import android.print.PrintManager;
import android.provider.MediaStore;
import android.provider.OpenableColumns;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyPermanentlyInvalidatedException;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import androidx.core.content.FileProvider;

import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.ByteBuffer;
import java.security.KeyStore;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/**
 * Shows the PDF Editor web app (bundled inside the APK) and connects it to Android:
 * "Open with" / Share for PDFs, saving to Downloads, sharing, picking files, and the Back button.
 */
public class MainActivity extends Activity {
    // Special address Android reserves for app files; gives the page a normal secure https origin.
    static final String HOST = "appassets.androidplatform.net";
    static final String START = "https://" + HOST + "/www/index.html";
    static final int PICK_FILES = 1;

    private WebView web;
    private ValueCallback<Uri[]> fileCallback;
    private volatile Uri incoming;          // file handed to us by another app
    private volatile String incomingName;
    private volatile boolean incomingWaiting;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        web = new WebView(this);
        web.setBackgroundColor(Color.BLACK);
        setContentView(web);

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setTextZoom(100);
        s.setSupportMultipleWindows(false);

        web.addJavascriptInterface(new Bridge(), "AndroidBridge");

        web.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest req) {
                return serve(req.getUrl());
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
                Uri u = req.getUrl();
                if (HOST.equals(u.getHost())) return false;
                // Outside links (like "get an API key") open in the phone's browser
                try { startActivity(new Intent(Intent.ACTION_VIEW, u)); } catch (ActivityNotFoundException ignored) { }
                return true;
            }
        });

        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (fileCallback != null) fileCallback.onReceiveValue(null);
                fileCallback = callback;
                List<String> types = new ArrayList<>();
                for (String a : params.getAcceptTypes())
                    for (String t : a.split(",")) { t = t.trim(); if (t.contains("/")) types.add(t); }
                Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                i.addCategory(Intent.CATEGORY_OPENABLE);
                if (types.size() == 1) i.setType(types.get(0));
                else {
                    i.setType("*/*");
                    if (!types.isEmpty()) i.putExtra(Intent.EXTRA_MIME_TYPES, types.toArray(new String[0]));
                }
                if (params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE) i.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                try { startActivityForResult(i, PICK_FILES); }
                catch (ActivityNotFoundException e) { fileCallback = null; return false; }
                return true;
            }
        });

        takeIncoming(getIntent());
        if (state != null) web.restoreState(state); else web.loadUrl(START);
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        if (takeIncoming(intent)) web.evaluateJavascript("window.onIncomingFile && window.onIncomingFile()", null);
    }

    /** Remembers a PDF sent by another app ("Open with" or "Share"). */
    private boolean takeIncoming(Intent i) {
        if (i == null) return false;
        Uri u = null;
        if (Intent.ACTION_VIEW.equals(i.getAction())) u = i.getData();
        else if (Intent.ACTION_SEND.equals(i.getAction())) u = i.getParcelableExtra(Intent.EXTRA_STREAM);
        if (u == null) return false;
        incoming = u;
        incomingName = displayName(u);
        incomingWaiting = true;
        return true;
    }

    /** Picks a file ending from the file type when the other app gives no name. */
    private String extFor(Uri u) {
        String t = getContentResolver().getType(u);
        if (t == null) return ".pdf";
        if (t.contains("wordprocessingml")) return ".docx";
        if (t.contains("spreadsheetml")) return ".xlsx";
        if (t.contains("ms-excel")) return ".xls";
        if (t.contains("csv")) return ".csv";
        if (t.contains("presentationml")) return ".pptx";
        return ".pdf";
    }

    private String displayName(Uri u) {
        String name = null;
        if ("content".equals(u.getScheme())) {
            try (Cursor c = getContentResolver().query(u, new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null)) {
                if (c != null && c.moveToFirst()) name = c.getString(0);
            } catch (Exception ignored) { }
        }
        if (name == null) name = u.getLastPathSegment();
        if (name == null || name.isEmpty()) name = "Document.pdf";
        if (!name.toLowerCase().matches(".*\\.(pdf|docx|xlsx|xlsm|xls|csv|pptx)$")) name += extFor(u);
        return name;
    }

    /** Serves the app's own files, and the incoming PDF, to the web page. */
    private WebResourceResponse serve(Uri url) {
        if (!HOST.equals(url.getHost())) return null;   // AI services etc. go to the internet as normal
        String path = url.getPath();
        if (path == null) return notFound();
        try {
            if (path.startsWith("/incoming/")) {
                if (incoming == null) return notFound();
                InputStream in = getContentResolver().openInputStream(incoming);
                return ok("application/pdf", in);
            }
            if (path.startsWith("/www/")) {
                String asset = path.substring(1);
                if (asset.endsWith(".gz")) asset += ".bin";   // see app/build.gradle copyWeb
                return ok(mime(path), getAssets().open(asset));
            }
        } catch (IOException | SecurityException e) {
            return notFound();
        }
        return notFound();
    }

    private static WebResourceResponse ok(String mime, InputStream in) {
        Map<String, String> h = new HashMap<>();
        h.put("Cache-Control", "no-store");
        h.put("Access-Control-Allow-Origin", "*");
        String enc = mime.startsWith("text/") || mime.contains("javascript") || mime.contains("json") ? "utf-8" : null;
        return new WebResourceResponse(mime, enc, 200, "OK", h, in);
    }

    private static WebResourceResponse notFound() {
        return new WebResourceResponse("text/plain", "utf-8", 404, "Not Found", new HashMap<>(), new ByteArrayInputStream(new byte[0]));
    }

    private static String mime(String p) {
        p = p.toLowerCase();
        if (p.endsWith(".html")) return "text/html";
        if (p.endsWith(".js") || p.endsWith(".mjs")) return "text/javascript";
        if (p.endsWith(".css")) return "text/css";
        if (p.endsWith(".json") || p.endsWith(".webmanifest")) return "application/json";
        if (p.endsWith(".png")) return "image/png";
        if (p.endsWith(".svg")) return "image/svg+xml";
        if (p.endsWith(".wasm")) return "application/wasm";
        return "application/octet-stream";
    }

    @Override
    protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        if (request != PICK_FILES || fileCallback == null) return;
        Uri[] picked = null;
        if (result == RESULT_OK && data != null) {
            if (data.getClipData() != null) {
                int n = data.getClipData().getItemCount();
                picked = new Uri[n];
                for (int k = 0; k < n; k++) picked[k] = data.getClipData().getItemAt(k).getUri();
            } else if (data.getData() != null) picked = new Uri[]{data.getData()};
        }
        fileCallback.onReceiveValue(picked);
        fileCallback = null;
    }

    @Override
    public void onBackPressed() {
        if (web.canGoBack()) web.goBack(); else super.onBackPressed();
    }

    @Override
    protected void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        web.saveState(out);
    }

    /* ---------- fingerprint or face ---------- */

    static final String FINGER_KEY = "pdf-lock-finger";

    private boolean fingerWorks() {
        BiometricManager m = getSystemService(BiometricManager.class);
        if (m == null) return false;
        if (Build.VERSION.SDK_INT >= 30) return m.canAuthenticate(BiometricManager.Authenticators.BIOMETRIC_STRONG) == BiometricManager.BIOMETRIC_SUCCESS;
        return m.canAuthenticate() == BiometricManager.BIOMETRIC_SUCCESS;
    }

    /** A key inside the phone's key store. It only works right after a finger or face match, and dies when a new finger is added. */
    private SecretKey fingerKey(boolean fresh) throws Exception {
        KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
        ks.load(null);
        if (!fresh) return (SecretKey) ks.getKey(FINGER_KEY, null);
        KeyGenParameterSpec.Builder b = new KeyGenParameterSpec.Builder(FINGER_KEY, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).setKeySize(256)
                .setUserAuthenticationRequired(true).setInvalidatedByBiometricEnrollment(true);
        if (Build.VERSION.SDK_INT >= 30) b.setUserAuthenticationParameters(0, KeyProperties.AUTH_BIOMETRIC_STRONG);
        KeyGenerator g = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        g.init(b.build());
        return g.generateKey();
    }

    private void fingerAnswer(boolean ok, String data) {
        runOnUiThread(() -> web.evaluateJavascript("window.onFinger && window.onFinger(" + ok + "," + JSONObject.quote(data) + ")", null));
    }

    /** Shows the phone's own fingerprint or face screen, then seals (or opens) the data. */
    private void finger(boolean seal, String base64) {
        runOnUiThread(() -> {
            try {
                byte[] in = Base64.decode(base64, Base64.DEFAULT);
                Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
                SecretKey key = fingerKey(seal);
                if (key == null) { fingerAnswer(false, "gone"); return; }
                if (seal) c.init(Cipher.ENCRYPT_MODE, key);
                else c.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(128, in, 0, 12));   // the first 12 bytes are the starting number
                BiometricPrompt.Builder b = new BiometricPrompt.Builder(this).setTitle(seal ? "Turn on fingerprint or face" : "Unlock PDF Editor")
                        .setNegativeButton("Use PIN", getMainExecutor(), (d, w) -> fingerAnswer(false, "cancel"));
                if (Build.VERSION.SDK_INT >= 30) b.setAllowedAuthenticators(BiometricManager.Authenticators.BIOMETRIC_STRONG);
                b.build().authenticate(new BiometricPrompt.CryptoObject(c), new CancellationSignal(), getMainExecutor(), new BiometricPrompt.AuthenticationCallback() {
                    @Override
                    public void onAuthenticationSucceeded(BiometricPrompt.AuthenticationResult r) {
                        try {
                            Cipher ready = r.getCryptoObject().getCipher();
                            if (!seal) { fingerAnswer(true, Base64.encodeToString(ready.doFinal(in, 12, in.length - 12), Base64.NO_WRAP)); return; }
                            byte[] body = ready.doFinal(in), iv = ready.getIV(), out = new byte[12 + body.length];
                            System.arraycopy(iv, 0, out, 0, 12);
                            System.arraycopy(body, 0, out, 12, body.length);
                            fingerAnswer(true, Base64.encodeToString(out, Base64.NO_WRAP));
                        } catch (Exception e) { fingerAnswer(false, "gone"); }
                    }

                    @Override
                    public void onAuthenticationError(int code, CharSequence says) { fingerAnswer(false, "cancel"); }
                });
            } catch (KeyPermanentlyInvalidatedException e) {
                fingerAnswer(false, "gone");
            } catch (Exception e) {
                fingerAnswer(false, "cancel");
            }
        });
    }

    /* ---------- printing ---------- */

    /** Hands a finished PDF to Android's print screen. */
    static class PdfPrint extends PrintDocumentAdapter {
        private final File file;
        private final String name;

        PdfPrint(File file, String name) { this.file = file; this.name = name; }

        @Override
        public void onLayout(PrintAttributes old, PrintAttributes now, CancellationSignal stop, LayoutResultCallback back, Bundle extras) {
            if (stop.isCanceled()) { back.onLayoutCancelled(); return; }
            back.onLayoutFinished(new PrintDocumentInfo.Builder(name).setContentType(PrintDocumentInfo.CONTENT_TYPE_DOCUMENT).build(), !now.equals(old));
        }

        @Override
        public void onWrite(PageRange[] pages, ParcelFileDescriptor to, CancellationSignal stop, WriteResultCallback back) {
            try (InputStream in = new FileInputStream(file); OutputStream out = new FileOutputStream(to.getFileDescriptor())) {
                byte[] buf = new byte[65536];
                for (int n; (n = in.read(buf)) > 0; ) {
                    if (stop.isCanceled()) { back.onWriteCancelled(); return; }
                    out.write(buf, 0, n);
                }
                back.onWriteFinished(new PageRange[]{PageRange.ALL_PAGES});
            } catch (IOException e) { back.onWriteFailed(e.getMessage()); }
        }

        @Override
        public void onFinish() { file.delete(); }
    }

    /** Things the web page can ask Android to do. */
    class Bridge {
        @JavascriptInterface
        public String getIncoming() {
            if (!incomingWaiting) return "";
            incomingWaiting = false;
            try {
                JSONObject o = new JSONObject();
                o.put("url", "https://" + HOST + "/incoming/" + System.nanoTime());
                o.put("name", incomingName);
                return o.toString();
            } catch (Exception e) { return ""; }
        }

        @JavascriptInterface
        public String saveFile(String name, String mime, String base64) {
            try {
                byte[] bytes = Base64.decode(base64, Base64.DEFAULT);
                ContentValues v = new ContentValues();
                v.put(MediaStore.Downloads.DISPLAY_NAME, name);
                v.put(MediaStore.Downloads.MIME_TYPE, mime);
                v.put(MediaStore.Downloads.IS_PENDING, 1);
                Uri uri = getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, v);
                if (uri == null) return "Could not save the file.";
                try (OutputStream out = getContentResolver().openOutputStream(uri)) { out.write(bytes); }
                v.clear();
                v.put(MediaStore.Downloads.IS_PENDING, 0);
                getContentResolver().update(uri, v, null, null);
                return "Saved to Downloads: " + name;
            } catch (Exception e) {
                return "Could not save: " + e.getMessage();
            }
        }

        @JavascriptInterface
        public String shareFile(String name, String mime, String base64) {
            try {
                File dir = new File(getCacheDir(), "share");
                dir.mkdirs();
                File[] old = dir.listFiles();
                if (old != null) for (File f : old) f.delete();
                File f = new File(dir, name.replaceAll("[\\\\/:*?\"<>|]", "_"));
                try (FileOutputStream out = new FileOutputStream(f)) { out.write(Base64.decode(base64, Base64.DEFAULT)); }
                Uri uri = FileProvider.getUriForFile(MainActivity.this, getPackageName() + ".files", f);
                Intent send = new Intent(Intent.ACTION_SEND);
                send.setType(mime);
                send.putExtra(Intent.EXTRA_STREAM, uri);
                send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                runOnUiThread(() -> startActivity(Intent.createChooser(send, "Share " + name)));
                return "";
            } catch (Exception e) {
                return "Could not share: " + e.getMessage();
            }
        }

        @JavascriptInterface
        public boolean fingerReady() { return fingerWorks(); }

        @JavascriptInterface
        public void fingerSeal(String base64) { finger(true, base64); }

        @JavascriptInterface
        public void fingerOpen(String base64) { finger(false, base64); }

        @JavascriptInterface
        public String printFile(String name, String base64) {
            try {
                File dir = new File(getCacheDir(), "print");
                dir.mkdirs();
                File f = File.createTempFile("print", ".pdf", dir);
                try (FileOutputStream out = new FileOutputStream(f)) { out.write(Base64.decode(base64, Base64.DEFAULT)); }
                runOnUiThread(() -> getSystemService(PrintManager.class).print(name, new PdfPrint(f, name), new PrintAttributes.Builder().build()));
                return "";
            } catch (Exception e) {
                return "Could not print: " + e.getMessage();
            }
        }

        /** iPhone photos (HEIC) become JPEG with the phone's own reader. Gives "" when the phone can't read it. */
        @JavascriptInterface
        public String photoToJpeg(String base64) {
            try {
                ImageDecoder.Source src = ImageDecoder.createSource(ByteBuffer.wrap(Base64.decode(base64, Base64.DEFAULT)));
                Bitmap b = ImageDecoder.decodeBitmap(src, (d, info, s) -> {
                    d.setAllocator(ImageDecoder.ALLOCATOR_SOFTWARE);
                    int most = Math.max(info.getSize().getWidth(), info.getSize().getHeight());
                    if (most > 2600) d.setTargetSampleSize((int) Math.ceil(most / 2600.0));
                });
                ByteArrayOutputStream out = new ByteArrayOutputStream();
                b.compress(Bitmap.CompressFormat.JPEG, 92, out);
                b.recycle();
                return Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP);
            } catch (Exception | OutOfMemoryError e) { return ""; }
        }

        @JavascriptInterface
        public String version() { return Build.VERSION.RELEASE; }
    }
}
