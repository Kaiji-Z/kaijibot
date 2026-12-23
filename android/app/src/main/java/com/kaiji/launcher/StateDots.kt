package com.kaiji.launcher

import android.content.res.ColorStateList
import android.view.View
import androidx.core.content.ContextCompat
import com.kaiji.launcher.core.StateDot

/**
 * The state dot beside a status line, in the colors the Control UI names its states with: ready
 * is ok, waiting on the network is warn, anything else is ink at its faintest.
 */
fun View.showStateDot(dot: StateDot) {
    backgroundTintList = ColorStateList.valueOf(ContextCompat.getColor(context, colorOf(dot)))
}

private fun colorOf(dot: StateDot): Int = when (dot) {
    StateDot.READY -> R.color.ok_text
    StateDot.WAITING -> R.color.warn_text
    StateDot.NEUTRAL -> R.color.ink_faint
}
