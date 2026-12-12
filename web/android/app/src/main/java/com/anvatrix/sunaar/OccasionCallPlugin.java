package com.anvatrix.sunaar;

import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "OccasionCall")
public class OccasionCallPlugin extends Plugin {
    @PluginMethod
    public void dial(PluginCall call) {
        String number = call.getString("number");
        if (number == null || !number.matches("\\+?[0-9]{6,15}")) {
            call.reject("A callable number is unavailable.");
            return;
        }
        try {
            getActivity().startActivity(new Intent(Intent.ACTION_DIAL, Uri.fromParts("tel", number, null)));
            call.resolve();
        } catch (ActivityNotFoundException | SecurityException error) {
            call.reject("The phone dialer could not open.", error);
        }
    }
}
