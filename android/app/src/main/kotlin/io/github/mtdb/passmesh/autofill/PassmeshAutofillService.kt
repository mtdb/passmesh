package io.github.mtdb.passmesh.autofill

import android.app.PendingIntent
import android.app.assist.AssistStructure
import android.content.Intent
import android.os.CancellationSignal
import android.service.autofill.AutofillService
import android.service.autofill.FillCallback
import android.service.autofill.FillRequest
import android.service.autofill.FillResponse
import android.service.autofill.SaveCallback
import android.service.autofill.SaveRequest
import android.widget.inline.InlinePresentationSpec
import io.github.mtdb.passmesh.keys.DeviceFiles
import io.github.mtdb.passmesh.ui.FillActivity
import kotlin.random.Random

/**
 * Offers to fill the login fields of other apps. It has no access to keys, entries or links: it
 * only finds the fields and opens [FillActivity], where the user chooses.
 */
class PassmeshAutofillService : AutofillService() {
    override fun onFillRequest(
        request: FillRequest,
        cancellationSignal: CancellationSignal,
        callback: FillCallback,
    ) {
        val structure = request.fillContexts.last().structure
        val keyboard = request.inlineSuggestionsRequest?.inlinePresentationSpecs?.firstOrNull()
        callback.onSuccess(loginRequest(structure)?.let { response(it, keyboard) })
    }

    /** passmesh never asks to save what the user types in other apps. */
    override fun onSaveRequest(request: SaveRequest, callback: SaveCallback) = callback.onSuccess()

    private fun loginRequest(structure: AssistStructure): LoginRequest? {
        // Android sets the component; the screen itself cannot choose it.
        val app = structure.activityComponent.packageName
        if (app == packageName || !DeviceFiles(noBackupFilesDir).exists()) return null
        val form = findLoginForm(screenOf(structure)) ?: return null
        TargetResolver(packageManager).resolve(app, form.webHost) ?: return null
        return LoginRequest.of(app, form)
    }

    /** [keyboard] is the style that the keyboard asks for, if it shows suggestions. */
    private fun response(login: LoginRequest, keyboard: InlinePresentationSpec?): FillResponse {
        // Android requires a mutable intent, to add its own extras. It cannot replace the component
        // or the extras set here.
        val authentication =
            PendingIntent.getActivity(
                this,
                Random.nextInt(),
                login.writeTo(Intent(this, FillActivity::class.java)),
                PendingIntent.FLAG_CANCEL_CURRENT or PendingIntent.FLAG_MUTABLE,
            )
        return FillResponse.Builder()
            .addDataset(lockedDataset(this, login, authentication.intentSender, keyboard))
            .build()
    }
}
