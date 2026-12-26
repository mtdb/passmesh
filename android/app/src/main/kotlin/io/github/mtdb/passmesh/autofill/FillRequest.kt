package io.github.mtdb.passmesh.autofill

import android.content.Context
import android.content.Intent
import android.content.IntentSender
import android.service.autofill.Dataset
import android.service.autofill.Field
import android.service.autofill.Presentations
import android.view.autofill.AutofillId
import android.view.autofill.AutofillValue
import android.widget.RemoteViews
import io.github.mtdb.passmesh.R

/**
 * The login fields of one screen of [packageName], as the service hands them to the fill screen.
 */
internal data class LoginRequest(
    val packageName: String,
    val webHost: String?,
    val ids: Map<LoginField, AutofillId>,
) {
    /** Writes every extra, even an absent one: the app that sends the intent could add it. */
    fun writeTo(intent: Intent): Intent =
        intent.putExtra(PACKAGE, packageName).putExtra(HOST, webHost).apply {
            LoginField.entries.forEach { putExtra(it.name, ids[it]) }
        }

    companion object {
        private const val PACKAGE = "package"
        private const val HOST = "host"

        fun of(packageName: String, form: LoginForm<AutofillId>): LoginRequest {
            val ids = buildMap {
                form.username?.let { put(LoginField.USERNAME, it) }
                form.password?.let { put(LoginField.PASSWORD, it) }
            }
            return LoginRequest(packageName, form.webHost, ids)
        }

        fun readFrom(intent: Intent): LoginRequest? {
            val packageName = intent.getStringExtra(PACKAGE) ?: return null
            val ids = buildMap {
                for (field in LoginField.entries) {
                    intent.getParcelableExtra(field.name, AutofillId::class.java)?.let {
                        put(field, it)
                    }
                }
            }
            if (ids.isEmpty()) return null
            return LoginRequest(packageName, intent.getStringExtra(HOST), ids)
        }
    }
}

/** The row that Android shows. It is the same whether or not an entry is linked. */
private fun datasetBuilder(context: Context): Dataset.Builder {
    val row = RemoteViews(context.packageName, R.layout.autofill_row)
    return Dataset.Builder(Presentations.Builder().setMenuPresentation(row).build())
}

/** A dataset without values, which opens the fill screen when the user taps it. */
internal fun lockedDataset(
    context: Context,
    request: LoginRequest,
    authentication: IntentSender,
): Dataset =
    datasetBuilder(context)
        .setAuthentication(authentication)
        .apply { request.ids.values.forEach { setField(it, Field.Builder().build()) } }
        .build()

/** The dataset that Android fills at once. [values] has at least one of the requested fields. */
internal fun filledDataset(
    context: Context,
    request: LoginRequest,
    values: Map<LoginField, String>,
): Dataset =
    datasetBuilder(context)
        .apply {
            for ((field, id) in request.ids) {
                val value = values[field] ?: continue
                setField(id, Field.Builder().setValue(AutofillValue.forText(value)).build())
            }
        }
        .build()
