package app.crate.player;

import android.app.Activity;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.os.Bundle;
import android.provider.OpenableColumns;
import android.util.Base64;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;

// Replaces the generated MainActivity so Crate's native add-ons are registered:
// the Spotify bridge (SpotifyRemotePlugin.java) and access to your own music files (CrateFilesPlugin below).
public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(SpotifyRemotePlugin.class);
        registerPlugin(CrateFilesPlugin.class);
        super.onCreate(savedInstanceState);
    }

    // Your own music files, chosen in Android's file picker with lasting read/write permission, so Crate can
    // play them after a restart and library cleanup can fix their tags. Crate never renames, moves or deletes them.
    // (Kept inside MainActivity.java so the build copies it without any change to the build steps.)
    @CapacitorPlugin(name = "CrateFiles")
    public static class CrateFilesPlugin extends Plugin {
        private static final int RW = Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION;

        private static String msg(Throwable t) {
            return t.getClass().getSimpleName() + (t.getMessage() != null ? ": " + t.getMessage() : "");
        }

        @PluginMethod
        public void pick(PluginCall call) {
            Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT);
            i.addCategory(Intent.CATEGORY_OPENABLE);
            i.setType("audio/*");
            i.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
            i.addFlags(RW | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);
            startActivityForResult(call, i, "picked");
        }

        @ActivityCallback
        private void picked(PluginCall call, ActivityResult result) {
            if (call == null) return;
            JSArray out = new JSArray();
            Intent data = result.getData();
            if (result.getResultCode() == Activity.RESULT_OK && data != null) {
                if (data.getClipData() != null) {
                    for (int k = 0; k < data.getClipData().getItemCount(); k++) add(out, data.getClipData().getItemAt(k).getUri());
                } else if (data.getData() != null) {
                    add(out, data.getData());
                }
            }
            JSObject r = new JSObject();
            r.put("files", out);
            call.resolve(r);
        }

        private void add(JSArray out, Uri uri) {
            if (uri == null) return;
            boolean writable = true;
            try {
                getContext().getContentResolver().takePersistableUriPermission(uri, RW);
            } catch (Exception e) {
                writable = false;
                try { getContext().getContentResolver().takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION); } catch (Exception ignored) { }
            }
            JSObject f = new JSObject();
            f.put("uri", uri.toString());
            f.put("writable", writable);
            try (Cursor c = getContext().getContentResolver().query(uri, null, null, null, null)) {
                if (c != null && c.moveToFirst()) {
                    int n = c.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                    int s = c.getColumnIndex(OpenableColumns.SIZE);
                    if (n >= 0) f.put("name", c.getString(n));
                    if (s >= 0 && !c.isNull(s)) f.put("size", c.getLong(s));
                }
            } catch (Exception ignored) { }
            out.put(f);
        }

        @PluginMethod
        public void read(PluginCall call) {
            String uri = call.getString("uri");
            if (uri == null) { call.reject("No file given"); return; }
            try (InputStream in = getContext().getContentResolver().openInputStream(Uri.parse(uri))) {
                if (in == null) { call.reject("Couldn't open the file"); return; }
                ByteArrayOutputStream buf = new ByteArrayOutputStream();
                byte[] chunk = new byte[65536];
                int n;
                while ((n = in.read(chunk)) > 0) buf.write(chunk, 0, n);
                JSObject r = new JSObject();
                r.put("data", Base64.encodeToString(buf.toByteArray(), Base64.NO_WRAP));
                call.resolve(r);
            } catch (Exception e) {
                call.reject(msg(e));
            }
        }

        // Replaces the file's contents (used for tag changes and for restoring the original tags).
        @PluginMethod
        public void write(PluginCall call) {
            String uri = call.getString("uri");
            String data = call.getString("data");
            if (uri == null || data == null) { call.reject("No file given"); return; }
            byte[] bytes;
            try { bytes = Base64.decode(data, Base64.NO_WRAP); } catch (Exception e) { call.reject("Bad file data"); return; }
            if (bytes.length == 0) { call.reject("Nothing to write"); return; }
            try (OutputStream out = getContext().getContentResolver().openOutputStream(Uri.parse(uri), "wt")) {
                if (out == null) { call.reject("Couldn't open the file for writing"); return; }
                out.write(bytes);
                out.flush();
                call.resolve();
            } catch (Exception e) {
                call.reject(msg(e));
            }
        }
    }
}
