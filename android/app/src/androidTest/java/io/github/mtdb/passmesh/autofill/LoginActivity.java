package io.github.mtdb.passmesh.autofill;

import android.app.Activity;
import android.os.Bundle;
import android.text.Editable;
import android.text.InputType;
import android.text.TextWatcher;
import android.view.View;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.TextView;

/**
 * The login form of another app. It shows the password it got, which is synthetic.
 *
 * <p>It is in Java because the test APK, whose process it runs in, has no Kotlin library.
 */
public class LoginActivity extends Activity {
    public static final String USERNAME = "Synthetic user";
    public static final String PASSWORD = "Synthetic password";
    public static final String RECEIVED = "Received: ";

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        EditText user = new EditText(this);
        user.setHint(USERNAME);
        user.setAutofillHints(View.AUTOFILL_HINT_USERNAME);
        EditText password = new EditText(this);
        password.setHint(PASSWORD);
        password.setInputType(
                InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
        TextView received = new TextView(this);
        password.addTextChangedListener(
                new TextWatcher() {
                    @Override
                    public void afterTextChanged(Editable text) {
                        received.setText(RECEIVED + text);
                    }

                    @Override
                    public void beforeTextChanged(CharSequence s, int a, int b, int c) {}

                    @Override
                    public void onTextChanged(CharSequence s, int a, int b, int c) {}
                });
        LinearLayout form = new LinearLayout(this);
        form.setOrientation(LinearLayout.VERTICAL);
        form.setFitsSystemWindows(true);
        form.addView(user);
        form.addView(password);
        form.addView(received);
        setContentView(form);
    }
}
