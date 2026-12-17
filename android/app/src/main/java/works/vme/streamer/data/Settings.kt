package works.vme.streamer.data

import android.content.Context

/**
 * Where the VME backend lives and how to authenticate to it.
 *
 * Previously these three strings were owned by
 * `RosterImportActivity`: it drew the fields, read them, and wrote
 * them to SharedPreferences under keys only it knew. That was fine
 * while import was the only screen that talked to the backend, but
 * it stopped being fine as soon as photos were fetched too -- the
 * settings were buried inside a task flow, so changing a password
 * meant walking into Import and *not* importing.
 *
 * Now they live here, one screen edits them
 * ([works.vme.streamer.ui.SettingsActivity]), and everything else
 * reads.
 *
 * ### Storage
 *
 * Plain SharedPreferences, password included. This is a
 * single-purpose device that lives in a kit bag and streams one
 * club's matches; the threat model is "someone picks up the phone",
 * against which app-private storage is already the meaningful
 * boundary. EncryptedSharedPreferences would add a Jetpack
 * dependency and a keystore failure mode -- an operator locked out
 * courtside because a key migration failed is a worse outcome than
 * the one it prevents.
 */
object Settings {

    private const val PREFS = "vme"
    // Key names carried over verbatim from RosterImportActivity so
    // devices that already had a server configured keep it across
    // the move -- a silent wipe here would look like the setting
    // "didn't save".
    private const val KEY_BASE_URL = "vme.base_url"
    private const val KEY_USER = "vme.user"
    private const val KEY_PASS = "vme.pass"
    // Not a team setting and not a match setting: it describes the
    // hall's wifi, so it belongs to the device and sticks until the
    // operator changes it.
    private const val KEY_QUALITY = "stream.quality"
    private const val KEY_HEVC = "stream.hevc"
    private const val KEY_INPUT = "stream.input"
    private const val KEY_AUTO_BITRATE = "stream.auto_bitrate"
    private const val KEY_AUTO_DEFAULTED = "stream.auto_defaulted"
    // Handed over by VME, never typed; see siteAccess().
    private const val KEY_SITE_URL = "site.url"
    private const val KEY_SITE_TOKEN = "site.token"
    // Which team Home shows (see TeamSelection). A view choice, not a
    // setting: it only decides what is listed and preselected.
    private const val KEY_SELECTED_TEAM = "home.team"

    private fun prefs(ctx: Context) =
        ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    /** Base URL, scheme + host + port, no trailing slash. Blank when
     *  never configured. */
    fun baseUrl(ctx: Context): String =
        prefs(ctx).getString(KEY_BASE_URL, "").orEmpty().trim().trimEnd('/')

    fun user(ctx: Context): String = prefs(ctx).getString(KEY_USER, "").orEmpty()

    fun password(ctx: Context): String = prefs(ctx).getString(KEY_PASS, "").orEmpty()

    /**
     * Both fields empty -> null, meaning "send no Authorization
     * header at all", which is what a dev backend with no auth
     * wants. Anything else passes through as-is: IIS accepts
     * `DOMAIN\user`, `user@domain` and bare `user` as Basic.
     */
    fun credentials(ctx: Context): VmeClient.Credentials? {
        val u = user(ctx)
        val p = password(ctx)
        return if (u.isEmpty() && p.isEmpty()) null
               else VmeClient.Credentials(u, p)
    }

    /**
     * How much bandwidth the stream may use. See [StreamQuality].
     *
     * Auto became the default after phones already had a preset saved,
     * so a saved choice is moved to Auto once; anything picked after
     * that is kept as before.
     */
    fun streamQuality(ctx: Context): StreamQuality {
        val p = prefs(ctx)
        if (!p.getBoolean(KEY_AUTO_DEFAULTED, false)) {
            p.edit()
                .putString(KEY_QUALITY, StreamQuality.Auto.key)
                .putBoolean(KEY_AUTO_DEFAULTED, true)
                .apply()
            return StreamQuality.Auto
        }
        return StreamQuality.fromKey(p.getString(KEY_QUALITY, null))
    }

    fun setStreamQuality(ctx: Context, quality: StreamQuality) {
        prefs(ctx).edit().putString(KEY_QUALITY, quality.key).apply()
    }

    /**
     * H.265 instead of H.264, over enhanced RTMP.
     *
     * Off by default and deliberately so: it is worth roughly a third
     * of the bitrate, but it depends on the phone's encoder and the
     * ingest agreeing, and the failure mode is a stream that never
     * comes up. Opting in is a decision to test before a match.
     */
    fun useHevc(ctx: Context): Boolean = prefs(ctx).getBoolean(KEY_HEVC, false)

    fun setUseHevc(ctx: Context, on: Boolean) {
        prefs(ctx).edit().putBoolean(KEY_HEVC, on).apply()
    }

    /**
     * Where Auto last settled, in bits per second, or null. The next
     * stream starts from it rather than from scratch: the same hall
     * usually has the same link, and climbing from a guess costs the
     * first minute of the match.
     */
    fun autoBitrate(ctx: Context): Int? =
        prefs(ctx).getInt(KEY_AUTO_BITRATE, 0).takeIf { it > 0 }

    fun setAutoBitrate(ctx: Context, bps: Int) {
        prefs(ctx).edit().putInt(KEY_AUTO_BITRATE, bps).apply()
    }

    /** HDMI adapter or the phone's own camera. See [VideoInput]. */
    fun videoInput(ctx: Context): VideoInput =
        VideoInput.fromKey(prefs(ctx).getString(KEY_INPUT, null))

    fun setVideoInput(ctx: Context, input: VideoInput) {
        prefs(ctx).edit().putString(KEY_INPUT, input.key).apply()
    }

    /**
     * The public site's address and this phone's token for it, or null
     * until VME has handed them over (see
     * [SiteClient.refreshAccessFromVme]).
     *
     * Kept here beside the VME address, same storage and same
     * reasoning: app-private prefs are the boundary that matters on a
     * kit-bag phone. Never shown or logged -- the settings screen shows
     * only the host.
     */
    fun siteAccess(ctx: Context): SiteClient.Access? {
        val p = prefs(ctx)
        val url = p.getString(KEY_SITE_URL, "").orEmpty().trim().trimEnd('/')
        val token = p.getString(KEY_SITE_TOKEN, "").orEmpty()
        return if (url.isBlank() || token.isBlank()) null else SiteClient.Access(url, token)
    }

    fun setSiteAccess(ctx: Context, url: String, token: String) {
        prefs(ctx).edit()
            .putString(KEY_SITE_URL, url.trim().trimEnd('/'))
            .putString(KEY_SITE_TOKEN, token)
            .apply()
    }

    /** The team Home shows: a slug, [TeamSelection.ALL], or null when
     *  never chosen. Use [TeamSelection.choose] to resolve it against
     *  the teams actually on the phone. */
    fun selectedTeam(ctx: Context): String? =
        prefs(ctx).getString(KEY_SELECTED_TEAM, null)?.takeIf { it.isNotBlank() }

    fun setSelectedTeam(ctx: Context, slug: String) {
        prefs(ctx).edit().putString(KEY_SELECTED_TEAM, slug).apply()
    }

    /** True once there is at least a URL to talk to. */
    fun isConfigured(ctx: Context): Boolean = baseUrl(ctx).isNotBlank()

    fun save(ctx: Context, baseUrl: String, user: String, password: String) {
        prefs(ctx).edit()
            .putString(KEY_BASE_URL, baseUrl.trim().trimEnd('/'))
            .putString(KEY_USER, user)
            .putString(KEY_PASS, password)
            .apply()
    }
}
