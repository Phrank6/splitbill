package com.splitbill.app;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Matrix;
import android.graphics.Rect;
import android.media.ExifInterface;
import android.net.Uri;
import android.os.Bundle;
import android.provider.MediaStore;
import android.speech.RecognitionListener;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;
import android.util.Base64;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import androidx.core.content.FileProvider;

import com.google.mlkit.vision.common.InputImage;
import com.google.mlkit.vision.text.Text;
import com.google.mlkit.vision.text.TextRecognition;
import com.google.mlkit.vision.text.TextRecognizer;
import com.google.mlkit.vision.text.chinese.ChineseTextRecognizerOptions;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

public class MainActivity extends Activity {
    private static final int REQ_CAMERA = 11, REQ_GALLERY = 12, REQ_FILE = 13;
    private static final int PERM_CAMERA = 21, PERM_AUDIO = 22;

    private WebView web;
    private Uri cameraUri;
    private ValueCallback<Uri[]> fileCallback;
    private SpeechRecognizer recognizer;
    private boolean listening = false;
    private boolean finalSent = true;
    private String voiceLang = "zh-CN";
    private final StringBuilder voiceText = new StringBuilder();
    private TextRecognizer ocr;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        web = new WebView(this);
        setContentView(web);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(true);
        s.setTextZoom(100);
        web.setWebViewClient(new WebViewClient());
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> cb, FileChooserParams p) {
                if (fileCallback != null) fileCallback.onReceiveValue(null);
                fileCallback = cb;
                Intent i = new Intent(Intent.ACTION_GET_CONTENT);
                i.addCategory(Intent.CATEGORY_OPENABLE);
                i.setType("*/*");
                startActivityForResult(Intent.createChooser(i, "选择文件"), REQ_FILE);
                return true;
            }
        });
        web.addJavascriptInterface(new Bridge(), "AndroidBridge");
        web.loadUrl("file:///android_asset/index.html");
        ocr = TextRecognition.getClient(new ChineseTextRecognizerOptions.Builder().build());
    }

    @Override
    public void onBackPressed() {
        web.evaluateJavascript("(window.__onBack && window.__onBack()) ? 'y' : 'n'", value -> {
            if (value == null || !value.contains("y")) MainActivity.super.onBackPressed();
        });
    }

    @Override
    protected void onDestroy() {
        if (recognizer != null) recognizer.destroy();
        if (ocr != null) ocr.close();
        super.onDestroy();
    }

    private void js(String fn, JSONObject payload) {
        final String code = "window." + fn + " && window." + fn + "(" + JSONObject.quote(payload.toString()) + ")";
        runOnUiThread(() -> web.evaluateJavascript(code, null));
    }

    private JSONObject obj(String k, Object v) {
        JSONObject o = new JSONObject();
        try { o.put(k, v); } catch (Exception ignored) { }
        return o;
    }

    // ---------------- JS bridge ----------------
    class Bridge {
        @JavascriptInterface
        public void scanReceipt(String kind) {
            runOnUiThread(() -> {
                if ("camera".equals(kind)) {
                    if (checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
                        requestPermissions(new String[]{Manifest.permission.CAMERA}, PERM_CAMERA);
                    } else openCamera();
                } else openGallery();
            });
        }

        @JavascriptInterface
        public void startVoice(String lang) {
            voiceLang = lang == null || lang.isEmpty() ? "zh-CN" : lang;
            runOnUiThread(() -> {
                if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
                    requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, PERM_AUDIO);
                } else beginVoice();
            });
        }

        @JavascriptInterface
        public void stopVoice() { runOnUiThread(MainActivity.this::endVoice); }

        @JavascriptInterface
        public void share(String text) {
            runOnUiThread(() -> {
                Intent i = new Intent(Intent.ACTION_SEND);
                i.setType("text/plain");
                i.putExtra(Intent.EXTRA_TEXT, text);
                startActivity(Intent.createChooser(i, "分享"));
            });
        }

        @JavascriptInterface
        public void saveFile(String name, String content) {
            runOnUiThread(() -> {
                try {
                    File f = new File(getCacheDir(), name);
                    try (FileOutputStream o = new FileOutputStream(f)) { o.write(content.getBytes(StandardCharsets.UTF_8)); }
                    Uri u = FileProvider.getUriForFile(MainActivity.this, "com.splitbill.app.fileprovider", f);
                    Intent i = new Intent(Intent.ACTION_SEND);
                    i.setType("application/json");
                    i.putExtra(Intent.EXTRA_STREAM, u);
                    i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                    startActivity(Intent.createChooser(i, "保存 / 发送备份"));
                } catch (Exception e) {
                    share(content);
                }
            });
        }
    }

    @Override
    public void onRequestPermissionsResult(int code, String[] perms, int[] res) {
        boolean ok = res.length > 0 && res[0] == PackageManager.PERMISSION_GRANTED;
        if (code == PERM_CAMERA) {
            if (ok) openCamera(); else js("__nativeOcr", obj("error", "没有相机权限，可以改用“选图片”"));
        } else if (code == PERM_AUDIO) {
            if (ok) beginVoice(); else js("__nativeVoice", obj("error", "没有麦克风权限"));
        }
    }

    // ---------------- camera / gallery ----------------
    private void openCamera() {
        try {
            File dir = new File(getCacheDir(), "shots");
            if (!dir.exists()) dir.mkdirs();
            File f = new File(dir, "receipt_" + System.currentTimeMillis() + ".jpg");
            cameraUri = FileProvider.getUriForFile(this, "com.splitbill.app.fileprovider", f);
            Intent i = new Intent(MediaStore.ACTION_IMAGE_CAPTURE);
            i.putExtra(MediaStore.EXTRA_OUTPUT, cameraUri);
            i.addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_READ_URI_PERMISSION);
            startActivityForResult(i, REQ_CAMERA);
        } catch (Exception e) {
            js("__nativeOcr", obj("error", "打不开相机：" + e.getMessage()));
        }
    }

    private void openGallery() {
        Intent i = new Intent(Intent.ACTION_GET_CONTENT);
        i.setType("image/*");
        i.addCategory(Intent.CATEGORY_OPENABLE);
        startActivityForResult(Intent.createChooser(i, "选择小票照片"), REQ_GALLERY);
    }

    @Override
    protected void onActivityResult(int req, int result, Intent data) {
        super.onActivityResult(req, result, data);
        if (req == REQ_FILE) {
            if (fileCallback != null) {
                Uri u = (result == RESULT_OK && data != null) ? data.getData() : null;
                fileCallback.onReceiveValue(u == null ? null : new Uri[]{u});
                fileCallback = null;
            }
            return;
        }
        if (req != REQ_CAMERA && req != REQ_GALLERY) return;
        if (result != RESULT_OK) { js("__nativeOcr", obj("cancelled", true)); return; }
        Uri uri = req == REQ_CAMERA ? cameraUri : (data != null ? data.getData() : null);
        if (uri == null) { js("__nativeOcr", obj("error", "没有拿到图片")); return; }
        js("__nativeOcr", obj("status", "正在本地识别小票…"));
        runOcr(uri);
    }

    // ---------------- OCR (ML Kit, on-device) ----------------
    private Bitmap loadBitmap(Uri uri, int maxSide) throws Exception {
        BitmapFactory.Options b = new BitmapFactory.Options();
        b.inJustDecodeBounds = true;
        try (InputStream in = getContentResolver().openInputStream(uri)) { BitmapFactory.decodeStream(in, null, b); }
        int sample = 1;
        while (Math.max(b.outWidth, b.outHeight) / (sample * 2) >= maxSide) sample *= 2;
        BitmapFactory.Options o = new BitmapFactory.Options();
        o.inSampleSize = sample;
        Bitmap bmp;
        try (InputStream in = getContentResolver().openInputStream(uri)) { bmp = BitmapFactory.decodeStream(in, null, o); }
        if (bmp == null) throw new Exception("图片解码失败");
        int rot = 0;
        try (InputStream in = getContentResolver().openInputStream(uri)) {
            int ori = new ExifInterface(in).getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL);
            if (ori == ExifInterface.ORIENTATION_ROTATE_90) rot = 90;
            else if (ori == ExifInterface.ORIENTATION_ROTATE_180) rot = 180;
            else if (ori == ExifInterface.ORIENTATION_ROTATE_270) rot = 270;
        } catch (Exception ignored) { }
        if (rot != 0) {
            Matrix m = new Matrix();
            m.postRotate(rot);
            bmp = Bitmap.createBitmap(bmp, 0, 0, bmp.getWidth(), bmp.getHeight(), m, true);
        }
        return bmp;
    }

    private String thumb(Bitmap bmp) {
        float sc = Math.min(1f, 700f / Math.max(bmp.getWidth(), bmp.getHeight()));
        Bitmap t = Bitmap.createScaledBitmap(bmp, Math.max(1, Math.round(bmp.getWidth() * sc)), Math.max(1, Math.round(bmp.getHeight() * sc)), true);
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        t.compress(Bitmap.CompressFormat.JPEG, 55, out);
        return "data:image/jpeg;base64," + Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP);
    }

    private void runOcr(Uri uri) {
        final Bitmap bmp;
        try { bmp = loadBitmap(uri, 2400); } catch (Exception e) { js("__nativeOcr", obj("error", "读取图片失败：" + e.getMessage())); return; }
        ocr.process(InputImage.fromBitmap(bmp, 0))
            .addOnSuccessListener(text -> {
                JSONObject o = new JSONObject();
                try { o.put("text", rowsToText(text)); o.put("image", thumb(bmp)); } catch (Exception ignored) { }
                js("__nativeOcr", o);
            })
            .addOnFailureListener(e -> js("__nativeOcr", obj("error", "识别失败：" + e.getMessage())));
    }

    /** Receipts put item names and prices in different blocks; rebuild visual rows by y-overlap, then sort by x. */
    private static String rowsToText(Text text) {
        List<Text.Line> lines = new ArrayList<>();
        for (Text.TextBlock b : text.getTextBlocks()) for (Text.Line l : b.getLines()) if (l.getBoundingBox() != null) lines.add(l);
        Collections.sort(lines, (a, b) -> Integer.compare(a.getBoundingBox().centerY(), b.getBoundingBox().centerY()));
        List<List<Text.Line>> rows = new ArrayList<>();
        for (Text.Line l : lines) {
            Rect r = l.getBoundingBox();
            List<Text.Line> target = null;
            if (!rows.isEmpty()) {
                List<Text.Line> last = rows.get(rows.size() - 1);
                Rect lr = last.get(0).getBoundingBox();
                int h = Math.min(r.height(), lr.height());
                if (Math.abs(r.centerY() - lr.centerY()) < h * 0.6) target = last;
            }
            if (target == null) { target = new ArrayList<>(); rows.add(target); }
            target.add(l);
        }
        // median line height, used to detect big vertical gaps (end of the item list on most receipts)
        List<Integer> hs = new ArrayList<>();
        for (Text.Line l : lines) hs.add(l.getBoundingBox().height());
        Collections.sort(hs);
        int medH = hs.isEmpty() ? 20 : Math.max(1, hs.get(hs.size() / 2));
        StringBuilder sb = new StringBuilder();
        int prevBottom = Integer.MIN_VALUE;
        for (List<Text.Line> row : rows) {
            int top = Integer.MAX_VALUE, bottom = Integer.MIN_VALUE;
            for (Text.Line l : row) { top = Math.min(top, l.getBoundingBox().top); bottom = Math.max(bottom, l.getBoundingBox().bottom); }
            if (prevBottom != Integer.MIN_VALUE && top - prevBottom > medH * 1.6) sb.append('\n');
            prevBottom = bottom;
            Collections.sort(row, (a, b) -> Integer.compare(a.getBoundingBox().left, b.getBoundingBox().left));
            for (int i = 0; i < row.size(); i++) { if (i > 0) sb.append(' '); sb.append(row.get(i).getText()); }
            sb.append('\n');
        }
        return sb.toString();
    }

    // ---------------- voice (SpeechRecognizer, prefers offline) ----------------
    private void beginVoice() {
        if (!SpeechRecognizer.isRecognitionAvailable(this)) {
            js("__nativeVoice", obj("error", "这台手机没有语音识别服务，可以用键盘上的语音输入"));
            return;
        }
        if (recognizer == null) {
            recognizer = SpeechRecognizer.createSpeechRecognizer(this);
            recognizer.setRecognitionListener(new Listener());
        }
        voiceText.setLength(0);
        listening = true;
        listenOnce();
    }

    private void listenOnce() {
        Intent i = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
        i.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
        i.putExtra(RecognizerIntent.EXTRA_LANGUAGE, voiceLang);
        i.putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true);
        i.putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true);
        i.putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, 2500L);
        recognizer.startListening(i);
    }

    private void endVoice() {
        if (!listening) return;
        listening = false;
        finalSent = false;
        if (recognizer != null) recognizer.stopListening();
        // onResults normally delivers the last segment; fall back if it never comes
        web.postDelayed(() -> { if (!finalSent) sendVoice("", true); }, 1500);
    }

    private void sendVoice(String partial, boolean fin) {
        JSONObject o = new JSONObject();
        try {
            String sep = voiceText.length() > 0 && !partial.isEmpty() ? "，" : "";
            o.put("text", voiceText + sep + partial);
            o.put("final", fin);
            o.put("listening", !fin);
        } catch (Exception ignored) { }
        if (fin) finalSent = true;
        js("__nativeVoice", o);
    }

    class Listener implements RecognitionListener {
        public void onReadyForSpeech(Bundle b) { }
        public void onBeginningOfSpeech() { }
        public void onRmsChanged(float v) { }
        public void onBufferReceived(byte[] b) { }
        public void onEndOfSpeech() { }
        public void onEvent(int t, Bundle b) { }

        public void onPartialResults(Bundle b) {
            ArrayList<String> r = b.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
            if (listening && r != null && !r.isEmpty()) sendVoice(r.get(0), false);
        }

        public void onResults(Bundle b) {
            ArrayList<String> r = b.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
            if (r != null && !r.isEmpty() && !r.get(0).isEmpty()) {
                if (voiceText.length() > 0) voiceText.append("，");
                voiceText.append(r.get(0));
            }
            if (listening) { sendVoice("", false); listenOnce(); } // keep listening until user taps stop
            else if (!finalSent) sendVoice("", true);
        }

        public void onError(int err) {
            if (listening && (err == SpeechRecognizer.ERROR_NO_MATCH || err == SpeechRecognizer.ERROR_SPEECH_TIMEOUT)) { listenOnce(); return; }
            if (!listening) { if (!finalSent) sendVoice("", true); return; }
            listening = false;
            if (voiceText.length() > 0) { sendVoice("", true); return; }
            String msg = err == SpeechRecognizer.ERROR_NETWORK || err == SpeechRecognizer.ERROR_NETWORK_TIMEOUT
                ? "需要联网或在系统设置里下载离线语音包" : err == SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS ? "没有麦克风权限" : "语音识别出错（" + err + "）";
            js("__nativeVoice", obj("error", msg));
        }
    }
}
