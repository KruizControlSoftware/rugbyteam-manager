# Control tooltip checklist

Reviewed 27–28 December 2026. Ticks mark the 188 approved entries. The 25 skipped entries retain their previous behaviour. Keep item numbers stable.

Repeated instances with the same action share a description. Different actions on the same button have separate entries. For example, each lineup position uses the same selector, while switching to the pitch and switching to the list are two actions. Navigation, conditional dialogs, error states, narrow screens and administrator tools are included.

Use the shared 1.5-second hover delay. Preserve existing player details, legends and disabled explanations when adding action text. Keep validation errors and recovery dialogs separate.

## Matchday Lineup

[MatchdayLineupPitch](apps/web/src/components/MatchdayLineupPitch.tsx)

- [x] 001 **Show pitch** — Button
      Approved — This button switches from position-list to pitch-view, without changing the lineup.
- [x] 002 **Show position list** — Button
      Approved — This button switches from pitch-view to position-list, without changing the lineup.
- [x] 003 **Save Lineup** — Button
      Approved — This button saves the new lineup for your future matches.
- [x] 004 **Discard Draft** — Button
      Approved — This button will undo the changes to your lineup and restores it to your previous lineup.
- [x] 005 **Auto-Assign** — Button · retain the explanation when disabled
      Keeps your saved starters and fills vacant positions with available A-side players. Save the lineup to make the changes permanent.
- [x] 006 **Replace Draft** — Confirmation button
      Approved — Use to confirm that you want to replace the lineup. These changes are not permanent until saved afterwards.
- [x] 007 **Cancel** — Auto-Assign confirmation button
      Approved — Use to close this dialog and keep your current lineout, including any manual edits.
- [x] 008 **Player for position** — Select · all 15 positions. Instructions are shown only for empty positions.
      Approved — This dropdown lets you choose a player for this position, thereby removing any player currently in that position, or select “Unassigned” to clear this position.
- [x] 009 **Remove player from position** — × button on each occupied pitch card
      Approved — Remove this player from the starting XV and return him to the replacements. The position will be left empty.
- [x] 010 **Move a starter** — Draggable pitch card · preserve the player preview
      Approved — Drag this player to another position on the pitch or back to the replacements. If the new position is occupied, the player there returns to the replacements.
- [x] 011 **Move a replacement** — Draggable bench card · preserve the player preview
      Approved — Drag this player onto the pitch to fill a position. If the position is occupied, the current player returns to the replacements.
- [x] 012 **Save Lineout & Finish Onboarding** — Button · onboarding only
      Approved — Save your starting XV lineup and finish the onboarding process. After a short while, during which the system sets up your team and schedule, you will arrive in the Dashboard. Please don't close your window until all preparations have finished.

## Planning

[index](apps/web/src/routes/_authenticated/index.tsx)

- [x] 013 **Lineup** — Tab
      Approved — Choose your starting XV and manage your replacements for upcoming matches.
- [x] 014 **Training** — Tab
      Updated — Plan your weekly training sessions and assign players to drills.
- [x] 015 **Triggers** — Tab
      Approved — This is where you’ll be able to set automatically triggered behaviour for your players during attended and unattended matches.

## Weekly Training Planner

- **Training and recovery times** — After 16:00 GMT, signing in processes today’s training if it’s still pending. Otherwise, the daily rollover processes it at midnight GMT before attribute losses and the other rollover steps.

[WeeklyTrainingScheduler](apps/web/src/components/WeeklyTrainingScheduler.tsx)

- [x] 016 **Select Drill** — Button · each available weekday and lane
      Approved — Select this day and training lane to see which drills you can schedule here.
- [x] 017 **Close** — Button on the drill chooser
      Approved — Close the drill chooser without changing your training schedule.
- [x] 018 **Choose a drill** — Button · retain drill details
      Approved — Schedule this drill to start in the selected time slot and training lane. You can add players afterwards.
- [x] 019 **Add Player** — Button to open the participant dialog
      Updated — Choose available players for this drill.
      The Add Player, Full and Locked hints include the drill’s eligibility, squad type and tactical groups.
- **Add players summary** — Description and unmodified effects in two columns, excluding energy cost.
- **Add players position** — Show the tactical units for this training position.
- **Stop an active drill** — Cancel keeps the remaining benefits. Confirm removes the drill and discards the remaining benefits.
- [x] 020 **Add a specific player** — Checkbox · retain the player preview
      Updated — Tick to select this player for the drill.

## Club Roster

[SquadRosterTable](apps/web/src/components/SquadRosterTable.tsx)

- [x] 021 **All** — Squad filter button
      Approved — Show players from both the A-side and the Youth Academy. Your other filters stay in place.
- [x] 022 **A-side** — Squad filter button
      Approved — Show only the starting XV and replacements. Your other filters stay in place.
- [x] 023 **Youth Academy** — Squad filter button
      Approved — Show only Youth Academy players. Your other filters stay in place.
- [x] 024 **Speciality** — Select
      Approved — Choose a position group to filter the roster. If your selected position falls outside that group, the Position filter resets to All Positions.
- [x] 025 **Position** — Select
      Approved — Choose a position to show only players who specialise in it. Select All Positions to clear this filter.
- [x] 026 **ALL** — Attribute filter button
      Approved — Show all 16 attributes for the players currently listed.
- [x] 027 **Physical** — Attribute filter button
      Approved — Show only the physical attributes (Constitution, Height, Strength, Speed, Agility and Stamina) for the players currently listed.
- [x] 028 **Technical** — Attribute filter button
      Approved — Show only the technical attributes (Handling, Tackling, Rucking and Kicking) for the players currently listed.
- [x] 029 **Mental** — Attribute filter button
      Approved — Show only the mental attributes (Vision, Composure, Discipline and Aggression), plus Energy and Morale, for the players currently listed.
- [x] 030 **View synergy** — Magnifying glass button
      Approved — See how well this player works with each of his club-mates.
- [ ] 031 **Sort by Player** — Header button · retain the colour key
      Skipped
- [ ] 032 **Sort by Speciality** — Header button · retain the position groups
      Skipped
- [ ] 033 **Sort by Age** — Header button · retain the age rules
      Skipped
- [ ] 034 **Sort by Loyalty** — Header button · retain the rating explanation
      Skipped
- [ ] 035 **Sort by attribute** — Header buttons · CON, Height, STR, SPD, AGI, STA, HND, TCK, RCK, KCK, VIS, CMP, DSC, AGG, NRG and MOR. Preserve existing descriptions and priorities
      Skipped

## Teammate Synergy Matrix

[SquadRosterTable](apps/web/src/components/SquadRosterTable.tsx)

- [x] 036 **Only Affected** — Checkbox
      Approved — Show only club-mates whose positions matter for this player’s synergy. Your other filters stay in place.
- [x] 037 **Club-mate squad** — Select
      Approved — Choose which group of club-mates to show. Select All club-mates to clear this filter.
- [x] 038 **Club-mate position** — Select
      Approved — Choose a position to show only club-mates who specialise in it. Select All Positions to clear this filter.

## Navigation

[Header](apps/web/src/components/Header.tsx)

- [x] 039 **Navigation menu** — Hamburger button
      Approved — Open or close the main navigation menu.
- [x] 040 **Home** — Desktop and mobile navigation
      Approved — Open your club dashboard to see upcoming events, season progress and system status.
- [x] 041 **Schedule** — Desktop and mobile navigation
      Approved — View this month’s fixtures and results and set your preferred home kick-off time.
- [x] 042 **Squad** — Desktop and mobile navigation
      Updated — View your club roster, compare player attributes and review team chemistry and tactical mastery.
- [x] 043 **Planning** — Desktop and mobile navigation
      Updated — Choose your matchday lineup, plan weekly training and set triggers for automated behaviour during attended and unattended matches.
- [x] 044 **Leaderboard** — Desktop and mobile navigation
      Approved — View your match results, check the Championship standings and see where your club ranks globally.
- [x] 045 **Open user menu** — Avatar button
      Updated — Open the user menu to manage your account, edit your profile, open Preferences, consult the Wiki, ask for support or log out.
- [x] 046 **Account** — Menu item
      Approved — Manage your account settings.
- [x] 047 **Profile** — Menu item
      Approved — Edit your manager alias, preferred language, club colours and avatar.
- [x] 047c **Preferences** — Menu item
      Suggested — Open your game preferences.
- [x] 047a **Wiki** — New menu item with its own supplied tooltip
      Approved — Consult the online encyclopidia to better understand the mechanics behind this game.
- [x] 047b **Support** — New menu item with its own supplied tooltip
      Approved — Send a request for assistance to support via an online form.
- [x] 048 **Log out** — Menu item
      Approved — End your current session and return to the login screen.

## Home

[HomeCards](apps/web/src/components/HomeCards.tsx) · [HomeDetails](apps/web/src/components/HomeDetails.tsx)

- [x] 049 **Challenge** — Challenge match button
      Approved — Choose from up to five available teams ranked just above yours and review their lineups before starting a Challenge.
- [x] 050 **Challenge (remaining/total)** — Friendly match button
      Approved — Choose an opponent for a friendly match. The numbers show how many friendlies you have left today out of your daily allowance.
- [x] 051 **Refresh Data** — System Status button
      Approved — Check the server for updates and refresh the information on your dashboard.
- [x] 052 **Refresh data to check for the latest values** — Button inside a data advisory
      Approved — Check for updated values. The warning will disappear once the data is confirmed.
- [x] 053 **Check again** — Button after a refresh request
      Approved — Ask the server again whether the latest values are available.

## Match Schedule

[SeasonScheduleView](apps/web/src/components/SeasonScheduleView.tsx) · [MatchCalendar](apps/web/src/components/MatchCalendar.tsx) · [ReviewFixturesModal](apps/web/src/components/ReviewFixturesModal.tsx) · [SeasonReviewModal](apps/web/src/components/SeasonReviewModal.tsx)

- [x] 054 **Home Kick-Off (local time)** — Select
      Approved — Choose your preferred kick-off time for home matches in your local time zone. Changes take effect on the date shown below.
- [x] 055 **Previous days** — Calendar button
      Approved — Show earlier days of this season in the calendar
- [x] 056 **Next days** — Calendar button
      Approved — Show later days of this season in the calendar
- [ ] 057 **Show next match** — Match counter button · retain the day’s results
      Skipped
- [x] 058 **Close Review** — Fixture review button
      Approved — Close the fixture review. You can view your fixtures again at any time in Schedule.
- [x] 059 **Enter New Season** — Season review button
      Approved — Close last season’s review and see your fixtures for the new season.

## Leaderboard

[LeaderboardView](apps/web/src/components/LeaderboardView.tsx) · [DashboardResults](apps/web/src/components/DashboardResults.tsx) · [PreviousResults](apps/web/src/components/PreviousResults.tsx) · [SeasonScheduleView](apps/web/src/components/SeasonScheduleView.tsx) · [GlobalRankingView](apps/web/src/components/GlobalRankingView.tsx)

- [x] 060 **Results** — Tab
      Approved — View your club’s match results for this season and the previous two seasons.
- [x] 061 **Standings** — Tab
      Approved — See where your club stands in its Championship division or review the final standings from the past two seasons.
- [x] 062 **Ranking** — Tab
      Approved — See where your club ranks globally.
- [x] 063 **Search team names** — Results search field
      Approved — Enter all or part of a home or away team’s name to filter the results.
- [x] 064 **Results season** — Select
      Approved — Choose a season to see your club’s match results for that season.
- [x] 065 **Date** — Results sort button
      Approved — Sort matches by date and kick-off time. Click again to reverse the order.
- [ ] 066 **Type** — Results sort button · retain the type legend
      Skipped
- [x] 067 **Home** — Results sort button
      Approved — Sort matches alphabetically by the home team’s name. Click again to reverse the order.
- [x] 068 **Score** — Results sort button
      Approved — Sort matches by the home team’s score, then by the away team’s score. Click again to reverse the order.
- [x] 069 **Away** — Results sort button
      Approved — Sort matches alphabetically by the away team’s name. Click again to reverse the order.
- [x] 070 **Current Season** — Standings tab
      Approved — View the current standings in your Championship division.
- [x] 071 **Past Seasons** — Standings tab
      Approved — Review the final standings in your Championship division for the past two seasons.
- [x] 072 **Archived season** — Standings select
      Approved — Choose a past season to see the final standings in the division your club played in that season.
- [x] 073 **Search team rankings** — Ranking search field
      Approved — Search by team name, global rank or change in rank. The top three teams stay visible.
- [x] 074 **Team name** — Ranking sort button
      Approved — Sort teams alphabetically by name. Click again to reverse the order.
- [x] 075 **Ranking** — Ranking sort button
      Approved — Sort teams by their global rank. Click again to reverse the order.
- [x] 076 **Delta** — Ranking sort button
      Approved — Sort teams by how many places they’ve gained or lost in the global ranking. Click again to reverse the order.
- [x] 077 **Previous** — Ranking page button
      Approved — Show the previous page of teams in the global ranking.
- [x] 078 **Next** — Ranking page button
      Approved — Show the next page of teams in the global ranking.

## Friendly and Challenge matches

[MatchOpponentFlow](apps/web/src/components/MatchOpponentFlow.tsx)

- [x] 079 **Search team names** — Opponent search field
      Approved — Enter all or part of a team’s name to filter the list of available opponents.
- [x] 080 **Sort teams by** — Opponent select
      Approved — Sort available opponents by team name or global rank.
- [x] 081 **Select opponent** — Team button
      Approved — Preview this team’s lineup and previous results before deciding whether to play.
- [x] 082 **Previous** — Opponent page button
      Approved — Show the previous page of available opponents.
- [x] 083 **Next** — Opponent page button
      Approved — Show the next page of available opponents.
- [x] 084 **Cancel** — Opponent preview button
      Approved — Close this team’s preview and return to the list of available opponents.
- [x] 085 **Challenge** — Start a ranking challenge
      Approved — Start a Challenge match against this team. If you win, your clubs swap places in the global ranking.
- [x] 086 **Challenge** — Start a friendly
      Approved — Start a friendly match against this team. The result won’t affect your Championship standings or global ranking.
- [x] 087 **Resume Challenge** — Button
      Approved — Return to the Challenge match already in progress against this team.
- [x] 088 **Already Played** — Disabled challenge button
      Approved — You’ve already completed your Challenge match for today.

## Live Match

[MatchFlowNotification](apps/web/src/components/MatchFlowNotification.tsx) · [LiveMatchWindow](apps/web/src/components/LiveMatchWindow.tsx)

- [x] 089 **Watch** — Header button
      Approved — Open the Live Match Window to follow the match's progress and give tactical instructions to your own team. You can start watching 10 seconds before kick-off.
- [x] 090 **Close live match window** — × button
      Approved — Close the Live Match Window. You can open it again later with the Watch button while the match is still in progress.
- [x] 091 **Resize pitch and tactical panel** — Horizontal divider
      Approved — Drag this divider up or down to give more space to the pitch or the tactical panel.
- [x] 092 **Resize match panels** — Vertical divider
      Approved — Drag this divider left or right to give more space to the pitch and tactical panel or to the match commentary.

## User Profile and account deletion

[UserProfileView](apps/web/src/components/UserProfileView.tsx) · [MarkedForDeletionOverlay](apps/web/src/components/MarkedForDeletionOverlay.tsx)

- [x] 093 **Discard Draft** — Profile button
      Approved — Discard your unsaved changes and restore your last saved profile details.
- [x] 094 **Save changes and close User Profile** — × button
      Approved — Save your profile changes and return to your club dashboard.
- [x] 095 **Alias** — Text field
      Approved — Choose a unique manager alias of 3–30 characters using letters, numbers, hyphens or underscores.
- [x] 096 **Team** — Text field
      Approved — Enter a team name of 3–32 characters using letters, numbers, spaces, hyphens or apostrophes.
- [x] 097 **Nationality** — Select
      Approved — Select a country that you would like your club to represent.
- [x] 098 **Language** — Select
      Approved — Select your preferred language for the game.
- [x] 099 **Avatar** — File picker
      Approved — Choose an image to replace your avatar. It will be centrally cropped to 128 by 128 pixels and will be saved immediately.
- [x] 100 **Delete Account** — Button
      Approved — Review what happens when you delete your account. Deletion is only scheduled if you confirm.
- [x] 101 **Don’t Delete** — Confirmation button
      Approved — Close this dialog if you decided to keep your account active after all.
- [x] 102 **Delete** — Confirmation button
      Approved — Schedule your account for permanent deletion and log out immediately. You can sign in again to cancel before deletion starts.
- [x] 103 **Undo** — Deletion pending button
      Approved — Cancel the scheduled deletion and keep your account, profile, team, players and any progress that you have made.

## Team kit in club setup and User Profile

[TeamKitPicker](apps/web/src/components/TeamKitPicker.tsx)

- [x] 104 **Jersey** — Colour picker
      Approved — Choose the colour of your team’s jerseys.
- [x] 105 **Shorts** — Colour picker
      Approved — Choose the colour of your team’s shorts.

## Access and registration

[auth](apps/web/src/routes/auth.tsx)

- [x] 106 **Login** — Tab
      Approved — Open the sign-in form to access your existing account.
- [x] 107 **Register** — Tab
      Approved — Open the registration form to create a new account.
- [x] 108 **Reset** — Tab
      Approved — Open the password reset form to regain access to your account.
- [x] 109 **Email** — Login field
      Approved — Enter the email address you used to register your account.
- [x] 110 **Password** — Login field
      Approved — Enter your account password. If you’ve forgotten it, use the Reset tab.
- [x] 111 **Sign In** — Button
      Approved — Sign in to your account using the email address and password you entered.
- [x] 112 **Email** — Registration field
      Approved — Enter the email address you’ll use to sign in. We’ll send your verification code to this address.
- [x] 113 **Password** — Registration field
      Approved — Choose a password with at least 8 characters, including at least one uppercase letter and one number.
- [x] 114 **Confirm Password** — Registration field
      Approved — Enter your password again to make sure both entries match.
- [x] 115 **Create Manager Account** — Button
      Approved — Submit your registration and receive a six-digit verification code by email.
- [x] 116 **6-Digit Verification Code** — Email verification field
      Approved — Enter the six-digit code sent to your email address. If you requested a new code, use the most recent one.
- [x] 117 **Confirm Email** — Button
      Approved — Submit your code to verify your email address and return to the Login tab.
- [x] 118 **Resend verification code** — Button
      Approved — Request a new six-digit verification code by email. Please, check first if the current six-digit verification code has arrived in your spam folder.
- [x] 119 **Already verified? Return to Login** — Button
      Approved — Return to the Login tab if you’ve already verified your email address in another tab or on another device.
- [x] 120 **Account Email** — Password reset field
      Approved — Enter the email address linked to your account. We’ll send your password reset code to this address.
- [x] 121 **Send Reset Code** — Button
      Approved — Request a six-digit password reset code by email.
- [x] 122 **6-Digit Reset Code** — Password reset field
      Approved — Enter the six-digit password reset code sent to your email address. If you can’t find it, please also check your spam folder.
- [x] 123 **New Password** — Password reset field
      Approved — Choose a new password with at least 8 characters, including at least one uppercase letter and one number.
- [x] 124 **Confirm New Password** — Button
      Approved — Submit your reset code and new password, then return to the Login tab to sign in.
- [x] 125 **Use a different email** — Button
      Approved — Go back and enter a different email address to request a password reset code.

## Club setup

[onboarding](apps/web/src/routes/onboarding.tsx)

- [x] 126 **Manager Avatar** — File picker
      Approved — Choose an image for your avatar. It will be centrally cropped to 128 by 128 pixels and saved when you establish your club.
- [x] 127 **Manager Alias** — Text field
      Approved — Choose a unique manager alias of 3–30 characters using letters, numbers, hyphens or underscores.
- [x] 128 **Team Name** — Text field
      Approved — Enter a team name of 3–32 characters using letters, numbers, spaces, hyphens or apostrophes.
- [x] 129 **Club Nationality** — Select
      Approved — Select a country that you would like your club to represent.
- [x] 130 **Interface Language** — Select
      Approved — Select your preferred language for the game.
- [x] 131 **Preferred Home Kick-Off Time** — Select
      Approved — Choose your preferred kick-off time for home matches in your local time zone. You can change it later in Schedule.
- [x] 132 **Establish Club & Build Squad** — Button
      Approved — Establish your club and start the next onboarding phase: Create your players and build your squad.
- [x] 133 **Establish Club & Generate Squad** — Button
      Approved — Establish your club and automatically generate your entire squad. All players will have used up 90% of their available training points. After that you can review and edit each individual player before locking the initial values of their attributes.
- [x] 134 **Continue to Squad** — Recovery button
      Approved — Establish your club and start the next onboarding phase: Create your players and build your squad. You can check or replace your avatar in User Profile via the user menu after the onboarding process has completed.

## Squad creation

[onboarding-squad](apps/web/src/routes/_authenticated/onboarding-squad.tsx) · [OnboardingLockDialog](apps/web/src/components/OnboardingLockDialog.tsx)

- [x] 135 **Generate All** — Button
      Approved — Automatically generate your entire squad. All players will have used up 90% of their available training points. After that you can review and edit each individual player before locking the initial values of their attributes.
- [x] 136 **View squad** — Button
      Approved — Scroll down to "Squad Review" to see the players you’ve created so far.
- [x] 137 **Player position** — Select
      Approved — Choose the position this player will specialise in. You can then apply the position’s template to assign 90% of the player's training points to attributes that matter for this position. After that you can still tweak the attributes yourself.
- [x] 138 **Apply Template** — Button
      Approved — Replace the player’s current attribute settings with the selected position’s template. It allocates 90% of the player’s training points to the attributes that matter for this position. You can still adjust them afterwards.
- [x] 139 **Player Name** — Text field
      Approved — Enter a name for this player using 3–30 characters or use the automatically generated name.
- [x] 140 **Short** — Height button
      Approved — Set this player’s height to Short. This costs no training points and refunds any points already spent on height. A short player costs less training points, but has some disadvantages in for example the line-out.
- [x] 141 **Medium** — Height button
      Approved — Set this player’s height to Medium. This costs 50 training points in total and refunds any points spent above that amount. A medium-height player has more reach in for instance the line-out than a short player.
- [x] 142 **Tall** — Height button
      Approved — Set this player’s height to Tall. This costs 100 training points in total and refunds any points spent above that amount. A tall player has more reach in for instance the line-out than a medium-height player.
- [x] 143 **Huge** — Height button
      Approved — Set this player’s height to Huge. This costs 150 training points in total and gives the player the greatest reach in for instance the line-out.
- [x] 144 **−1** — Attribute buttons for all 12 trainable attributes
      Approved — Decrease this attribute by 1 and refund the training points spent on that increase. The number of training points refunded is shown underneath the attribute name.
- [x] 145 **+1** — Attribute buttons for all 12 trainable attributes
      Approved — Increase this attribute by 1 using the player’s available training points. The number of training points required is shown underneath the attribute name.
- [x] 146 **+5** — Attribute buttons for all 12 trainable attributes
      Approved — Increase this attribute by 5 using the player’s available training points. The training point cost per attribute point increase is mentioned underneath the attribute name
- [x] 147 **Reset Attributes** — Button
      Approved — Remove the applied template, reset all attributes to their starting values and refund all training points spent on this player.
- [x] 148 **Save Player** — New A-side player button
      Approved — Save the changes you’ve made to this player's attributes. You can still edit this player's attributes until you lock your squad: To edit, scroll down to the Squad Review, find this player's card and click on it.
- [x] 149 **Save Youth** — New youth player button
      Approved — Save the changes you’ve made to this youth player's attributes. You can still edit this player's attributes until you lock your squad: To edit, scroll down to the Squad Review, find this youth player's card and click on it.
- [x] 150 **Save Changes** — Edit button
      Approved — Save the changes you’ve made to this player's attributes. You can still edit this player's attributes until you lock your squad: To edit, scroll down to the Squad Review, find this player's card and click on it.
- [x] 151 **Cancel** — Unspent points dialog
      Approved — Postpone saving this player to make further changes to this player's attributes or to be able to undo the unsaved changes you have made thus far.
- [x] 152 **Save Player** — Unspent points dialog
      Approved — Save this player with the current attributes. You can spend any remaining training points on this player until you lock your squad. To select this player again for editing, scoll down to Squad Review, locate this player's card and click on it.
- [x] 153 **Edit player** — Squad Review card · retain the player preview
      Approved — Click this card to edit this player’s name or attributes. Editing a player manually in this way remains possible until you lock your squad.
- [x] 154 **Lock 35 Players & Proceed to Team Skills** — Button
      Approved — Opens the confirmation dialog that asks if you want to lock your squad and proceed to the next phase of the onboardig: Team Skills. In the confirmation dialog you can still cancel and return to the player editor to continue tweaking your players initial values. Important: Any unspent training points can be used to increase your team skills.
- [x] 155 **Satisfied with squad line-up** — Confirmation checkbox
      Approved — Tick this checkbox to enable the "Lock Permanently" button. This is a precaution, because after you have clicked on lock permanently, the initial attributes of your players will become locked for manual editing. After that only training drills or playing matches can improve a player's attributes.
- [x] 156 **Cancel** — Squad lock dialog
      Approved — Close this dialog and return to the player editor without locking your squad. Your changes will stay in place so you can spend (more of) the remaining training points to improve one or more of your players. Scroll down to the Squad Review and watch for any points left underneath the players' names, then click on that player.
- [x] 157 **Lock Permanently** — Squad lock dialog
      Approved — Permanently lock your players’ initial attributes and proceed to the next onboarding phase: Team Skills. Any unspent trainings points can there be used to increase your team skills. You’ll no longer be able to edit any of your player's attributes manually.

## Team Skills

[onboarding-chemistry](apps/web/src/routes/_authenticated/onboarding-chemistry.tsx) · [OnboardingLockDialog](apps/web/src/components/OnboardingLockDialog.tsx)

- [x] 158 **−1** — Buttons for all six team skills
      Approved — Decrease this skill by 1 and return the training points to your Savings Pool. The number of points refunded is shown underneath the skill name.
- [x] 159 **+1** — Buttons for all six team skills
      Approved — Increase this skill by 1 using training points from your Savings Pool. The number of points required is shown underneath the skill name.
- [x] 160 **+5** — Buttons for all six team skills
      Approved — Increase this skill by 5 using training points from your Savings Pool. This costs five times the amount shown underneath the skill name.
- [x] 161 **Reset Team Skills** — Button
      Approved — Reset all six team skills to 40 and refund all training points spent on them to your Savings Pool.
- [x] 162 **Lock Skills & Proceed** — Button
      Approved — Opens the confirmation dialog asking whether you want to lock your team skills and proceed to the last phase of the onboarding process: Your Matchday Lineup. You can still cancel and adjust your skills. Once you lock them, you lose any training points left in your Savings Pool.
- [x] 163 **Satisfied with skill allocation** — Confirmation checkbox
      Approved — Tick this checkbox to enable the ‘Lock Permanently’ button. This is a precaution, because lok permanently will lock your team skills for manual editing and any unspent trainings points will be lost.
- [x] 164 **Cancel** — Skill lock dialog
      Approved — Close this dialog without locking your team skills. Your current allocations stay in place so you can adjust them or spend any remaining training points.
- [x] 165 **Lock Permanently** — Skill lock dialog
      Approved — Permanently lock your team skills and proceed to the final step of onboarding: Your Matchday Lineup. You’ll lose any unspent training points and can no longer edit these skills manually. Your team skills will now only increase by assigning training drills and playing matches.

## Onboarding logout

[OnboardingLogout](apps/web/src/components/OnboardingLogout.tsx)

- [x] 166 **Cancel** — Confirmation button
      Approved — Close this dialog and continue onboarding without logging out.
- [x] 167 **Log out** — Confirmation button
      Approved — Log out and return to the login screen. You can sign in later to continue onboarding from your last saved step.

## Draft conflicts and recovery

[OfflineDraftReview](apps/web/src/components/OfflineDraftReview.tsx) · [RecoveryDialog](apps/web/src/components/RecoveryDialog.tsx) · [__root](apps/web/src/routes/__root.tsx)

- [x] 168 **Keep current version** — Radio button
      Approved — In order to solve a synchronisation mismatch, select the visible data as your current version and discard the conflicting offline edit in memory on this device. You’ll still need to click Apply Choice to discard the edit in memory.
- [x] 169 **Use offline edit** — Radio button
      Approved — To resolve the synchronisation mismatch, select the offline edit stored on this device as your current version. You’ll still need to save it after clicking Apply Choice.
- [x] 170 **Apply Choice** — Button
      Approved — Use the selected version as the version to keep using, discard the other and close this dialog. You’ll still need to save any changes.
- [x] 171 **Keep Current Lineup** — Button for an incompatible offline lineup
      Approved — Keep your current lineup and discard the offline lineup on this device. The offline lineup can no longer be used because your squad has changed.
- [x] 172 **Reload** — Stale data dialog
      Approved — Reload this window to retrieve the latest data from the server before making further changes.
- [x] 173 **Retry** — Connection error dialog
      Approved — Try the interrupted action again once your internet connection has been restored.
- [ ] 174 **Reload** — Root error page link
      Skipped

## Shared dialogs and selects

[dialog](apps/web/src/components/ui/dialog.tsx) · [select](apps/web/src/components/ui/select.tsx)

- [x] 175 **Close** — Shared × button for dismissible dialogs, including Synergy, fixtures, season review, opponents, account deletion and the drill editor
      Approved — Close this dialog.
- [x] 176 **Scroll up** — Long select menu
      Approved — Scroll up to see earlier options in this list.
- [x] 177 **Scroll down** — Long select menu
      Approved — Scroll down to see more options in this list.

## Training Exercise Catalog · administrators

[TrainingOptionManager](apps/web/src/components/TrainingOptionManager.tsx)

- [x] 178 **Seed Default Drills** — Button
      Approved — Add any missing default drills to the catalog. Existing drills with the same name stay unchanged.
- [x] 179 **New Training Option** — Button
      Approved — Open the form to create a new training drill for the catalog.
- [x] 180 **Edit Drill** — Button
      Approved — Open the form to review or change this training drill’s settings.
- [x] 181 **Drill Name** — Text field
      Approved — Enter a name of up to 30 characters to identify this drill in the catalog and training planner.
- [x] 182 **Training Level** — Select
      Approved — Choose whether this drill is for a team, a group or an individual. Selecting Individual sets the maximum number of participants to one.
- [x] 183 **Description** — Text field
      Approved — Describe what the drill involves and which skills or attributes it helps improve.
- [x] 184 **Eligible Squad** — Select
      Approved — Choose who can take part in this drill. Allow only A-side players (up to 25) or include Youth Academy players as well (up to 35 in total).
- [x] 185 **Duration** — Number of days
      Approved — Enter how many consecutive weekdays this drill takes, from 1 to 5. The drill must fit within a single training week.
- [x] 186 **Training Lanes** — Number of lanes
      Approved — Enter how many of the three training lanes this drill occupies each day. Any remaining lanes are available for other drills.
- [x] 187 **Scrum Cohesion** — Team benefit field
      Approved — Enter 1 to 10 points to increase the team’s Scrum Cohesion. Leave this field blank if the drill doesn’t improve this skill.
- [x] 188 **Line-out Synchronisation** — Team benefit field
      Approved — Enter 1 to 10 points to increase the team’s Line-out Synchronisation. Leave this field blank if the drill doesn’t improve this skill.
- [x] 189 **Halfback Link** — Team benefit field
      Approved — Enter 1 to 10 points to increase the team’s Halfback Link. Leave this field blank if the drill doesn’t improve this skill.
- [x] 190 **Defensive Line Chemistry** — Team benefit field
      Approved — Enter 1 to 10 points to increase the team’s Defensive Line Chemistry. Leave this field blank if the drill doesn’t improve this skill.
- [x] 191 **Set Piece Routines** — Team benefit field
      Approved — Enter 1 to 10 points to increase the team’s Set Piece Routines. Leave this field blank if the drill doesn’t improve this skill.
- [x] 192 **Phase Play Structure** — Team benefit field
      Approved — Enter 1 to 10 points to increase the team’s Phase Play Structure. Leave this field blank if the drill doesn’t improve this skill.
- [ ] 193 **+1 Loyalty** — Checkbox
      Skipped
- [ ] 194 **+1 Teammate Synergy** — Checkbox
      Skipped
- [ ] 195 **Constitution** — Player benefit or cost field
      Skipped
- [ ] 196 **Strength** — Player benefit or cost field
      Skipped
- [ ] 197 **Speed** — Player benefit or cost field
      Skipped
- [ ] 198 **Agility** — Player benefit or cost field
      Skipped
- [ ] 199 **Stamina** — Player benefit or cost field
      Skipped
- [ ] 200 **Handling** — Player benefit or cost field
      Skipped
- [ ] 201 **Tackling** — Player benefit or cost field
      Skipped
- [ ] 202 **Rucking** — Player benefit or cost field
      Skipped
- [ ] 203 **Kicking** — Player benefit or cost field
      Skipped
- [ ] 204 **Vision** — Player benefit or cost field
      Skipped
- [ ] 205 **Composure** — Player benefit or cost field
      Skipped
- [ ] 206 **Discipline** — Player benefit or cost field
      Skipped
- [ ] 207 **Aggression** — Player benefit or cost field
      Skipped
- [ ] 208 **Morale Boost** — Player benefit or cost field
      Skipped
- [ ] 209 **Energy Cost** — Player benefit or cost field
      Skipped
- [x] 210 **Cancel** — Drill editor button
      Approved — Close the drill editor without saving your changes.
- [x] 211 **Save Training Option** — Drill editor button
      Approved — Save this training drill and its settings in the catalog.

## Coverage notes

- Use `aria-description` for plain control hints handled by the shared `TooltipProvider`. Use `AppMenuItem` for menu hints and keep action text inside any existing player or drill preview. An occupied position selector shows only the player preview. Empty selectors have the same visible and accessible hint.
- Item 081 covers the selected opponent’s lineup and previous results. The preview shows the latest five completed matches and lets you expand the list to see all retained results.

- The 12 attribute controls in squad creation cover Constitution, Strength, Speed, Agility, Stamina, Handling, Tackling, Rucking, Kicking, Vision, Composure and Discipline. The six team skills match the team benefit fields in the administration section.
- Existing action hints include Back to top, Mail and Messages, the onboarding logout icon, Cancel Edit, Remove exercise, Remove player and the live tactical switches. Dedicated information buttons already show their underlying details. The Club Roster player name keeps its position and conditional stars.
- The shared slider and switch primitives have no standalone use in the current views. The six live switches already explain the tactics. The two draggable live panel dividers are included separately.
- Do not count individual menu options in a field, a busy label for an existing action, internal colour inputs behind their visible swatches, static values, hidden footer links or unused components as separate controls.

## Squad and training additions, 29 December 2026

- **Players** — View your club roster, player attributes and teammate synergy.
- **Team** — Review your team’s chemistry and tactical mastery.
- **Scheduled drill** — Show only its description on the drill name.
- **Scheduled drill effects** — Show the matching player attribute or team skill description on each label. Energy Cost and Morale Boost use Energy and Morale. Player Synergy explains how well the players who train together work with one another.
- **Remove drill** — Remove this drill and its participants from the schedule. Completed training results are kept.
- **Drill name in Add players** — Show only its description.
- **Search players** — Search available players by name.
- **∆Q** — increase in quality that completing this training drill would cause, using the modifiers for crucial, important and niche attributes
- **Usefulness → All players** — Do not filter on usefulness.
- **Usefulness → Crucial only** — Show only players who have at least one crucial attribute increased by this drill.
- **Usefulness → Important only** — Show only players who have at least one important attribute increased by this drill, but no crucial attributes.
- **Usefulness → Niche only** — Show only players who have at least one niche attribute increased by this drill, but no crucial or important attributes.
- **Usefulness → Hide with none** — Hide the players who do not benefit from this drill.
- **Usefulness → Selected only** — Show only the players that have already been selected.
- **Position** — Show players who specialise in any of the chosen positions. Choose All Positions to clear this filter.
- **Cancel** — Close without adding players.
- **Select all** — Fill the remaining places with visible players, starting with the largest projected Quality gains.
- **Select none** — Clear all selections, including players hidden by filters.
- **Select** — Add all selected players to this drill, including those hidden by filters.
- **Add players → Age** — Show the Prodigy, Prime, Veteran or Sage description for the player's age. The adjacent player preview shows the individual energy cost.
- **Training catalog → Tactical units** — Players in any selected unit can join this drill. All removes position restrictions.

## Next week’s training

- **Edit next week** — Edit this slot for next week only. An occupied slot refers to its entire drill.
- **Next week** — View next week’s training plan without changing this week’s drills.
- **This week** — Return to this week’s training schedule.
- **Check again** — Check whether today’s training has finished processing.
- **Remove drill next week** — Remove next week’s drill and its participants only.
