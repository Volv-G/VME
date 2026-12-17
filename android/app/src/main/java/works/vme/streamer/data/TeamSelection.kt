package works.vme.streamer.data

/**
 * Which team Home is showing: one of the teams on this phone, or all of
 * them at once ([ALL]).
 *
 * Pure Kotlin, no Android, so the choice and the filtering can be unit
 * tested on the JVM (see TeamSelectionTest). The remembered choice is
 * kept by [Settings.selectedTeam]; nothing else is stored, and teams and
 * matches stay exactly where they are on disk.
 */
object TeamSelection {

    /** "Every team": what Home showed before there was a choice. Not a
     *  valid slug ([slugify] never makes one). */
    const val ALL = "*"

    /**
     * The team to show: the one remembered if it is still on the phone
     * (or [ALL]), else the first team in [slugs] (the order Home lists
     * them in), else null when there are no teams at all.
     */
    fun choose(slugs: List<String>, saved: String?): String? = when {
        slugs.isEmpty() -> null
        saved == ALL -> ALL
        saved != null && saved in slugs -> saved
        else -> slugs.first()
    }

    /** Is [team] shown when [selected] is chosen? Null or [ALL]: every
     *  team is. */
    fun shows(selected: String?, team: String): Boolean =
        selected == null || selected == ALL || selected == team

    /** [items] belonging to the selected team, in their own order. */
    fun <T> filter(items: List<T>, selected: String?, teamOf: (T) -> String): List<T> =
        if (selected == null || selected == ALL) items else items.filter { teamOf(it) == selected }

    /** The team a new match or schedule entry should start on: the
     *  selected one when it is a single team on the phone, else null
     *  (the caller keeps its own default). */
    fun preferred(slugs: List<String>, selected: String?): String? =
        selected?.takeIf { it != ALL && it in slugs }
}
