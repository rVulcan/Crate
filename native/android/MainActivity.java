package app.crate.player;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

// Replaces the generated MainActivity so Crate's Spotify bridge is registered.
public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(SpotifyRemotePlugin.class);
        super.onCreate(savedInstanceState);
    }
}
