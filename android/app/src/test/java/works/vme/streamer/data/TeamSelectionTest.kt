package works.vme.streamer.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class TeamSelectionTest {

    private val slugs = listOf("NW_Jrs._15_Grey", "NW_Jrs._16_Grey")

    @Test fun keepsTheRememberedTeam() {
        assertEquals("NW_Jrs._16_Grey", TeamSelection.choose(slugs, "NW_Jrs._16_Grey"))
    }

    @Test fun firstTeamWhenNothingRemembered() {
        assertEquals("NW_Jrs._15_Grey", TeamSelection.choose(slugs, null))
    }

    @Test fun firstTeamWhenTheRememberedOneWasDeleted() {
        assertEquals("NW_Jrs._15_Grey", TeamSelection.choose(slugs, "Gone_Team"))
    }

    @Test fun allTeamsIsKept() {
        assertEquals(TeamSelection.ALL, TeamSelection.choose(slugs, TeamSelection.ALL))
    }

    @Test fun nothingWithoutTeams() {
        assertNull(TeamSelection.choose(emptyList(), "NW_Jrs._16_Grey"))
        assertNull(TeamSelection.choose(emptyList(), TeamSelection.ALL))
    }

    @Test fun filtersToTheSelectedTeam() {
        val items = listOf("a" to "NW_Jrs._15_Grey", "b" to "NW_Jrs._16_Grey", "c" to "NW_Jrs._16_Grey")
        assertEquals(listOf("b", "c"), TeamSelection.filter(items, "NW_Jrs._16_Grey") { it.second }.map { it.first })
    }

    @Test fun allOrNothingSelectedShowsEverything() {
        val items = listOf("a" to "x", "b" to "y")
        assertEquals(items, TeamSelection.filter(items, TeamSelection.ALL) { it.second })
        assertEquals(items, TeamSelection.filter(items, null) { it.second })
    }

    @Test fun showsOnlyTheSelectedTeam() {
        assertTrue(TeamSelection.shows("x", "x"))
        assertFalse(TeamSelection.shows("x", "y"))
        assertTrue(TeamSelection.shows(TeamSelection.ALL, "y"))
        assertTrue(TeamSelection.shows(null, "y"))
    }

    @Test fun preferredIsASingleTeamOnThePhone() {
        assertEquals("NW_Jrs._16_Grey", TeamSelection.preferred(slugs, "NW_Jrs._16_Grey"))
        assertNull(TeamSelection.preferred(slugs, TeamSelection.ALL))
        assertNull(TeamSelection.preferred(slugs, "Gone_Team"))
        assertNull(TeamSelection.preferred(slugs, null))
    }
}
