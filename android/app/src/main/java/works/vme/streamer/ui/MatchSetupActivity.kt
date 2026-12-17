package works.vme.streamer.ui

import android.app.AlertDialog
import android.content.Intent
import android.graphics.Color
import android.graphics.Typeface
import android.os.Bundle
import android.text.Editable
import android.text.InputType
import android.text.TextWatcher
import android.view.View
import android.view.Gravity
import android.view.ViewGroup
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.TextView
import androidx.activity.ComponentActivity
import works.vme.streamer.data.MatchStore
import works.vme.streamer.data.PhotoCache
import works.vme.streamer.data.Roster
import works.vme.streamer.data.Settings
import works.vme.streamer.data.SiteClient
import works.vme.streamer.data.Team
import works.vme.streamer.data.TeamSelection
import works.vme.streamer.data.TeamStore
import works.vme.streamer.data.VmeClient
import works.vme.streamer.data.VmeOrigin
import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * Two decisions per new match: which of the imported home teams is
 * playing, and who they are playing. Date defaults to today. Tournament
 * defaults to "Streamed" — the same string the export uses for the
 * folder name so a courtside-created match imports into a discoverable
 * subfolder in VME rather than the tournament root.
 *
 * There is no roster editor here for the opponent. A new opponent's
 * roster starts empty; players can be added on the fly from the live
 * screen when a substitution or per-player action needs one. An
 * opponent played before on this phone is reused whole instead --
 * players, colour and badge -- so they are set up once, not per match.
 *
 * The fixture can also be pulled from VME, which is worth it when the
 * match already exists there: the opponent's name as the library spells
 * it, their colour and badge, the date and the tournament folder. Typed
 * by hand, any of those can differ by a character, and then the export
 * creates a near-duplicate match beside the real one instead of landing
 * in it. Metadata only - the events are what this phone is about to
 * produce, not something to copy in.
 *
 * Or a club set up in VME can be picked (ClubPicker): the opponent's
 * name, which can then be made particular ("NW Jrs. Grey"), the colour
 * of theirs this team wears, and the badge.
 */
class MatchSetupActivity : ComponentActivity() {

    private lateinit var teams: List<Team>
    private var selectedTeam: Team? = null

    private lateinit var teamButton: Button
    private lateinit var importButton: Button
    private lateinit var opponentInput: EditText
    private lateinit var dateInput: EditText
    private lateinit var tournamentInput: EditText

    /**
     * Tournaments this phone has already used, most recent first.
     *
     * Derived from the matches on disk rather than kept as its own
     * list: a tournament exists precisely because a match is in it, so
     * there is nothing to keep in step and nothing to clean up when the
     * last match of one is deleted.
     */
    /** Opponent colour and badge from the last VME import, applied when
     *  the match is created. Null when the fixture was typed by hand. */
    private var importedColor: String? = null
    private var importedLogo: ByteArray? = null
    /** VME's address for the imported fixture. See [Match.vmeOrigin]. */
    private var importedOrigin: VmeOrigin? = null
    /** The opponent name that import brought, so its colour and badge
     *  are not pinned on a different opponent typed over it. */
    private var importedName: String? = null

    /** Opponents from earlier matches on this phone. */
    private val knownOpponents: List<Roster> by lazy { MatchStore(this).knownOpponents() }
    /** The earlier opponent this match reuses -- players, colour and
     *  badge -- or null for one met for the first time. Follows the
     *  name field, see [opponentChanged]. */
    private var reuse: Roster? = null
    private lateinit var reuseLabel: TextView
    /** The club picked, and the colour chosen of its; they win over an
     *  import or a reuse, being picked for this match on purpose. */
    private var club: works.vme.streamer.data.ClubStore.Club? = null
    private var clubColor: String? = null
    private lateinit var clubLabel: TextView

    private val knownTournaments: List<String> by lazy {
        MatchStore(this).list()
            .sortedByDescending { it.date }
            .map { it.tournament.trim() }
            .filter { it.isNotBlank() }
            .distinct()
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        teams = TeamStore(this).list()
        if (teams.isEmpty()) {
            // Should not happen — HomeActivity only shows the New Match
            // button when at least one team exists — but bail gracefully
            // if it does.
            AlertDialog.Builder(this)
                .setMessage("Import a team roster first.")
                .setPositiveButton("OK") { _, _ -> finish() }
                .show()
            return
        }
        // The team Home is showing, when it is one team.
        val preferred = TeamSelection.preferred(teams.map { it.slug }, Settings.selectedTeam(this))
        selectedTeam = teams.firstOrNull { it.slug == preferred } ?: teams.first()
        val root = buildUi()
        setContentView(root)
        root.applySystemBarInsets()
    }

    private fun buildUi(): View {
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(Color.BLACK)
            setPadding(24, 24, 24, 24)
        }

        root.addView(TextView(this).apply {
            text = "New match"
            setTextColor(Color.WHITE)
            textSize = 22f
            typeface = Typeface.DEFAULT_BOLD
        })

        root.addView(label("Home team"))
        teamButton = Button(this).apply {
            text = selectedTeam?.roster?.teamName ?: "Select..."
            setOnClickListener { pickTeam() }
        }
        root.addView(teamButton)

        importButton = Button(this).apply {
            text = "Import fixture from VME..."
            isEnabled = Settings.isConfigured(this@MatchSetupActivity)
            setOnClickListener { importFromVme() }
        }
        root.addView(importButton)
        if (!Settings.isConfigured(this)) {
            root.addView(TextView(this).apply {
                text = "Set the VME address in Settings to import fixtures."
                setTextColor(Color.GRAY)
                textSize = 11f
            })
        }

        root.addView(label("Opponent"))
        opponentInput = EditText(this).apply {
            hint = "e.g. Bellevue"
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_CAP_WORDS
            setTextColor(Color.WHITE)
            setHintTextColor(Color.GRAY)
            addTextChangedListener(object : TextWatcher {
                override fun beforeTextChanged(s: CharSequence?, a: Int, b: Int, c: Int) {}
                override fun onTextChanged(s: CharSequence?, a: Int, b: Int, c: Int) {}
                override fun afterTextChanged(s: Editable?) = opponentChanged()
            })
        }
        val opponentRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        opponentRow.addView(opponentInput, LinearLayout.LayoutParams(
            0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f,
        ))
        if (knownOpponents.isNotEmpty()) {
            opponentRow.addView(Button(this).apply {
                text = "Pick"
                setOnClickListener { pickOpponent() }
            })
        }
        opponentRow.addView(Button(this).apply {
            text = "Club"
            setOnClickListener { ClubPicker.pick(this@MatchSetupActivity, ::clubPicked) }
        })
        root.addView(opponentRow)
        clubLabel = TextView(this).apply {
            setTextColor(Color.GRAY)
            textSize = 11f
            visibility = View.GONE
            setOnClickListener {
                // Tapping the line drops the club again.
                club = null
                clubColor = null
                visibility = View.GONE
            }
        }
        root.addView(clubLabel)
        reuseLabel = TextView(this).apply {
            setTextColor(Color.GRAY)
            textSize = 11f
            visibility = View.GONE
        }
        root.addView(reuseLabel)

        root.addView(label("Date"))
        dateInput = EditText(this).apply {
            setText(SimpleDateFormat("yyyy-MM-dd", Locale.US).format(Date()))
            inputType = InputType.TYPE_CLASS_TEXT
            setTextColor(Color.WHITE)
        }
        root.addView(dateInput)

        root.addView(label("Tournament"))
        // Typed or picked. Typing stays possible because the first
        // match of a new tournament has nothing to pick from, but by
        // the second match of the weekend the name is already in the
        // list -- and a tournament typed two ways is two folders in
        // VME, which is only discovered later when the matches are
        // split across them.
        tournamentInput = EditText(this).apply {
            setText(knownTournaments.firstOrNull() ?: DEFAULT_TOURNAMENT)
            inputType = InputType.TYPE_CLASS_TEXT
            setTextColor(Color.WHITE)
        }
        val tournamentRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        tournamentRow.addView(tournamentInput, LinearLayout.LayoutParams(
            0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f,
        ))
        if (knownTournaments.isNotEmpty()) {
            tournamentRow.addView(Button(this).apply {
                text = "Pick"
                setOnClickListener { pickTournament() }
            })
        }
        root.addView(tournamentRow)

        // Push actions to the bottom so the New-match button is under
        // the thumb, not scrolled off.
        root.addView(View(this), LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, 0
        ).apply { weight = 1f })

        val actions = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
        actions.addView(Button(this).apply {
            text = "Cancel"
            setOnClickListener { finish() }
        })
        actions.addView(Button(this).apply {
            text = "Create + open"
            setOnClickListener { create() }
        })
        root.addView(actions)

        return root
    }

    private fun label(text: String) = TextView(this).apply {
        this.text = text
        setTextColor(Color.parseColor("#8FE38F"))
        textSize = 12f
        setPadding(0, 16, 0, 4)
    }

    private fun pickTeam() {
        val names = teams.map { it.roster.teamName.ifBlank { it.slug } }.toTypedArray()
        AlertDialog.Builder(this)
            .setTitle("Home team")
            .setItems(names) { _, which ->
                selectedTeam = teams[which]
                teamButton.text = names[which]
            }
            .show()
    }

    private fun create() {
        val team = selectedTeam ?: return
        val opponent = opponentInput.text.toString().trim()
        if (opponent.isBlank()) {
            AlertDialog.Builder(this)
                .setMessage("Enter an opponent name.")
                .setPositiveButton("OK", null).show()
            return
        }
        val date = dateInput.text.toString().trim()
        val tournament = tournamentInput.text.toString().trim()
            .ifBlank { DEFAULT_TOURNAMENT }
        // The imported address only applies to the fixture that was
        // imported: if the operator has since changed the date or the
        // tournament, this is a different match and sending its events
        // to the old one would file them under the wrong fixture.
        val origin = importedOrigin?.takeIf {
            it.date == date && it.tournament == tournament
        }
        var match = MatchStore(this).createMatch(
            homeTeam = team, opponentName = opponent,
            date = date, tournament = tournament,
            vmeOrigin = origin,
        )
        // Branding from a VME import, if there was one and the opponent
        // is still the one imported; else from the opponent reused.
        // VME's goes first because it is this fixture's own. Written
        // here rather than earlier because the badge is cached under
        // the match slug, which does not exist until now.
        val imported = importedName?.let {
            MatchStore.opponentKey(it) == MatchStore.opponentKey(opponent)
        } == true
        val picked = club
        val color = (if (picked != null) clubColor ?: picked.color else null)
            ?: (if (imported) importedColor else null) ?: reuse?.teamColor
        // Copied rather than pointed at: each match owns its badge, and
        // deleting the earlier match must not blank this one.
        val logo = picked?.logo?.let { runCatching { it.readBytes() }.getOrNull() }
            ?: (if (imported) importedLogo else null)
            ?: reuse?.localLogoPath?.let { runCatching { File(it).readBytes() }.getOrNull() }
        val players = reuse?.players.orEmpty()
        if (color != null || logo != null || players.isNotEmpty()) {
            val logoPath = logo?.let {
                PhotoCache.storeLogo(this, PhotoCache.opponentKey(match.slug), it)
            }
            match = match.copy(
                opponentRoster = match.opponentRoster.copy(
                    teamColor = color ?: match.opponentRoster.teamColor,
                    localLogoPath = logoPath ?: match.opponentRoster.localLogoPath,
                    players = players,
                ),
            )
        }
        MatchStore(this).save(match)
        // Jump straight into the live screen — this button is called
        // "Create + open" and the two things reliably happen together.
        startActivity(Intent(this, MatchLiveActivity::class.java).apply {
            putExtra(MatchLiveActivity.EXTRA_SLUG, match.slug)
        })
        finish()
    }

    // ---- import from VME ------------------------------------------

    /**
     * Tournament, then match, then fill the form.
     *
     * Two pickers rather than one long list of every match the team has
     * ever played: a season is hundreds, and the tournament is the
     * thing the operator actually knows at the gym.
     */
    private fun importFromVme() {
        val team = selectedTeam ?: return
        val base = Settings.baseUrl(this)
        if (base.isBlank()) return
        val creds = Settings.credentials(this)
        busy(true, "Loading tournaments...")
        Thread {
            val result = runCatching {
                VmeClient.listTournaments(base, team.slug, creds)
            }
            runOnUiThread {
                busy(false, null)
                result.onSuccess { tournaments ->
                    if (tournaments.isEmpty()) {
                        toast("No tournaments for ${team.slug} in VME.")
                    } else {
                        pickImportTournament(team, base, creds, tournaments)
                    }
                }.onFailure { toast("Could not reach VME: ${it.message}") }
            }
            // VME is in reach, so pick up the site link while it is --
            // after the pickers are on screen, so they do not wait on
            // it. Quietly; see SiteClient.refreshAccessFromVme.
            if (result.isSuccess) SiteClient.refreshAccessFromVme(applicationContext)
        }.start()
    }

    private fun pickImportTournament(
        team: Team,
        base: String,
        creds: VmeClient.Credentials?,
        tournaments: List<String>,
    ) {
        AlertDialog.Builder(this)
            .setTitle("Tournament")
            .setItems(tournaments.toTypedArray()) { _, which ->
                loadMatches(team, base, creds, tournaments[which])
            }
            .setNegativeButton("Cancel", null)
            .show()
    }

    private fun loadMatches(
        team: Team,
        base: String,
        creds: VmeClient.Credentials?,
        tournament: String,
    ) {
        busy(true, "Loading matches...")
        Thread {
            val result = runCatching {
                VmeClient.listMatches(base, team.slug, tournament, creds)
            }
            runOnUiThread {
                busy(false, null)
                result.onSuccess { matches ->
                    if (matches.isEmpty()) {
                        toast("No matches in $tournament.")
                    } else {
                        val labels = matches
                            .map { it.pickerLabel() }
                            .toTypedArray()
                        AlertDialog.Builder(this)
                            .setTitle(tournament)
                            .setItems(labels) { _, which ->
                                loadMeta(team, base, creds, tournament, matches[which])
                            }
                            .setNegativeButton("Cancel", null)
                            .show()
                    }
                }.onFailure { toast("Could not list matches: ${it.message}") }
            }
        }.start()
    }

    private fun loadMeta(
        team: Team,
        base: String,
        creds: VmeClient.Credentials?,
        tournament: String,
        summary: VmeClient.MatchSummary,
    ) {
        busy(true, "Loading fixture...")
        Thread {
            val result = runCatching {
                VmeClient.fetchMatchMeta(
                    base, team.slug, tournament, summary.date, summary.name, creds,
                )
            }
            runOnUiThread {
                busy(false, null)
                result.onSuccess { meta ->
                    importedName = meta.opponent
                    opponentInput.setText(meta.opponent)
                    dateInput.setText(meta.date)
                    tournamentInput.setText(meta.tournament)
                    importedColor = meta.opponentColor
                    importedLogo = meta.opponentLogo
                    // VME's own address for this fixture, kept verbatim.
                    // Everything else here is a display field the
                    // operator may edit; this is the identifier events
                    // go back to.
                    importedOrigin = VmeOrigin(
                        team = team.slug,
                        tournament = tournament,
                        date = meta.date,
                        name = meta.name,
                    )
                    toast(
                        "Imported ${meta.opponent}" +
                            (if (meta.opponentColor != null) ", colour" else "") +
                            (if (meta.opponentLogo != null) ", badge" else ", no badge")
                    )
                }.onFailure { toast("Could not load the fixture: ${it.message}") }
            }
        }.start()
    }

    /** Disable the button while a request is in flight, so a double tap
     *  cannot start two. */
    private fun busy(on: Boolean, label: String?) {
        importButton.isEnabled = !on && Settings.isConfigured(this)
        importButton.text = label ?: "Import fixture from VME..."
    }

    private fun toast(msg: String) =
        android.widget.Toast.makeText(this, msg, android.widget.Toast.LENGTH_LONG).show()

    /**
     * The name decides the reuse. Picking an opponent only fills the
     * name in; typing one already played picks it just the same, or a
     * typed "Bellevue" would start a second, bare Bellevue beside the
     * one with the badge. Typing any other name drops it.
     */
    private fun opponentChanged() {
        val key = MatchStore.opponentKey(opponentInput.text.toString())
        reuse = knownOpponents.firstOrNull { MatchStore.opponentKey(it.teamName) == key }
        val r = reuse
        reuseLabel.visibility = if (r == null) View.GONE else View.VISIBLE
        if (r != null) {
            val parts = listOfNotNull(
                r.teamColor?.let { "colour" },
                r.localLogoPath?.let { "badge" },
                r.players.size.takeIf { it > 0 }?.let { "$it player" + if (it == 1) "" else "s" },
            )
            reuseLabel.text = "Played before" +
                (if (parts.isEmpty()) "" else " - reusing " + parts.joinToString(", "))
        }
    }

    /** A club: its name unless another was typed, and its colour and badge. */
    private fun clubPicked(picked: works.vme.streamer.data.ClubStore.Club, color: String?) {
        val typed = opponentInput.text.toString().trim()
        val replaceable = typed.isBlank() ||
            listOfNotNull(club?.name, importedName).any { MatchStore.opponentKey(it) == MatchStore.opponentKey(typed) }
        club = picked
        clubColor = color
        if (replaceable) {
            opponentInput.setText(picked.name)
            opponentInput.setSelection(opponentInput.text.length)
        }
        clubLabel.text = "Club: ${picked.name}" +
            (color?.let { " · colour $it" } ?: "") +
            (if (picked.logo != null) " · badge" else "") +
            " - the name can be changed, e.g. \"${picked.name} Grey\". Tap to drop the club."
        clubLabel.visibility = View.VISIBLE
    }

    /** Choose from the opponents already played on this phone. */
    private fun pickOpponent() {
        val names = knownOpponents.map { it.teamName }.toTypedArray()
        AlertDialog.Builder(this)
            .setTitle("Opponent")
            .setItems(names) { _, which -> opponentInput.setText(names[which]) }
            .setNegativeButton("Cancel", null)
            .show()
    }

    /** Choose from the tournaments already on this phone. */
    private fun pickTournament() {
        val options = knownTournaments.toTypedArray()
        android.app.AlertDialog.Builder(this)
            .setTitle("Tournament")
            .setItems(options) { _, which -> tournamentInput.setText(options[which]) }
            .setNegativeButton("Cancel", null)
            .show()
    }

    companion object {
        /** Matches the folder the export lands in, so a courtside match
         *  imports into a discoverable subfolder rather than the
         *  tournament root. */
        private const val DEFAULT_TOURNAMENT = "Streamed"
    }
}
