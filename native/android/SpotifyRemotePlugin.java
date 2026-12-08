package app.crate.player;

// Crate <-> Spotify app bridge (Spotify's official App Remote SDK).
// Lets Crate start Spotify in the background and control it, so you never have to open Spotify yourself.
// Spotify still has to be installed and signed in (Premium), because it is the player underneath.

import android.content.Intent;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.spotify.android.appremote.api.ConnectionParams;
import com.spotify.android.appremote.api.Connector;
import com.spotify.android.appremote.api.SpotifyAppRemote;
import com.spotify.protocol.types.PlayerState;

@CapacitorPlugin(name = "SpotifyRemote")
public class SpotifyRemotePlugin extends Plugin {
    private SpotifyAppRemote remote;

    private static String msg(Throwable t) {
        return t == null ? "Spotify error" : t.getClass().getSimpleName() + (t.getMessage() != null ? ": " + t.getMessage() : "");
    }

    // Open the Spotify app (used when Crate has to remote-control it and it isn't running yet).
    @PluginMethod
    public void launch(PluginCall call) {
        Intent i = getContext().getPackageManager().getLaunchIntentForPackage("com.spotify.music");
        if (i == null) { call.reject("Spotify app not installed"); return; }
        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        getContext().startActivity(i);
        call.resolve();
    }

    @PluginMethod
    public void isInstalled(PluginCall call) {
        JSObject r = new JSObject();
        r.put("installed", SpotifyAppRemote.isSpotifyInstalled(getContext()));
        call.resolve(r);
    }

    @PluginMethod
    public void connect(PluginCall call) {
        if (remote != null && remote.isConnected()) { call.resolve(); return; }
        String clientId = call.getString("clientId");
        if (clientId == null || clientId.isEmpty()) { call.reject("Missing Spotify Client ID"); return; }
        String redirect = call.getString("redirectUri", "crate://callback");
        ConnectionParams params = new ConnectionParams.Builder(clientId)
                .setRedirectUri(redirect)
                .showAuthView(true)
                .build();
        // Spotify's App Remote must be started from the app's main (UI) thread; Capacitor runs plugin
        // methods on a background thread, where Spotify never answers.
        getActivity().runOnUiThread(() -> {
            if (remote != null) { SpotifyAppRemote.disconnect(remote); remote = null; }
            SpotifyAppRemote.connect(getActivity(), params, new Connector.ConnectionListener() {
                @Override
                public void onConnected(SpotifyAppRemote r) {
                    remote = r;
                    remote.getPlayerApi().subscribeToPlayerState().setEventCallback(SpotifyRemotePlugin.this::emit);
                    call.resolve();
                }

                @Override
                public void onFailure(Throwable t) {
                    remote = null;
                    call.reject(msg(t));
                }
            });
        });
    }

    private void emit(PlayerState ps) {
        JSObject o = new JSObject();
        o.put("paused", ps.isPaused);
        o.put("position", ps.playbackPosition);
        if (ps.track != null) {
            o.put("uri", ps.track.uri);
            o.put("duration", ps.track.duration);
            o.put("name", ps.track.name);
        }
        notifyListeners("playerState", o);
    }

    private boolean ready(PluginCall call) {
        if (remote == null || !remote.isConnected()) { call.reject("Spotify isn't connected"); return false; }
        return true;
    }

    @PluginMethod
    public void play(PluginCall call) {
        if (!ready(call)) return;
        String uri = call.getString("uri");
        if (uri == null) { call.reject("Missing track"); return; }
        remote.getPlayerApi().play(uri)
                .setResultCallback(e -> call.resolve())
                .setErrorCallback(t -> call.reject(msg(t)));
    }

    @PluginMethod
    public void pause(PluginCall call) {
        if (!ready(call)) return;
        remote.getPlayerApi().pause().setResultCallback(e -> call.resolve()).setErrorCallback(t -> call.reject(msg(t)));
    }

    @PluginMethod
    public void resume(PluginCall call) {
        if (!ready(call)) return;
        remote.getPlayerApi().resume().setResultCallback(e -> call.resolve()).setErrorCallback(t -> call.reject(msg(t)));
    }

    @PluginMethod
    public void seek(PluginCall call) {
        if (!ready(call)) return;
        Double pos = call.getDouble("position", 0.0);
        remote.getPlayerApi().seekTo(pos.longValue()).setResultCallback(e -> call.resolve()).setErrorCallback(t -> call.reject(msg(t)));
    }

    @PluginMethod
    public void disconnect(PluginCall call) {
        if (remote != null) SpotifyAppRemote.disconnect(remote);
        remote = null;
        call.resolve();
    }

    @Override
    protected void handleOnDestroy() {
        if (remote != null) SpotifyAppRemote.disconnect(remote);
        remote = null;
    }
}
