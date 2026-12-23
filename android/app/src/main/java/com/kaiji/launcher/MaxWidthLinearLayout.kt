package com.kaiji.launcher

import android.content.Context
import android.util.AttributeSet
import android.widget.LinearLayout

/**
 * A vertical column that fills the width it is given, but never past `home_column_width`: a phone
 * held upright is narrower than that and gets the page as before, while a wider screen (landscape,
 * a tablet) gets the same column in the middle instead of two cards stretched across it. Its parent
 * centers it (`layout_gravity="center_horizontal"`).
 *
 * The bound belongs to the column itself. A fixed width on the child of a ScrollView is honored
 * even when it is wider than the screen, and the column then overflows on both sides and clips its
 * own margins; and the ScrollView measures its child more than once (fill viewport), so a bound
 * applied anywhere above the column would be undone on the second pass.
 */
class MaxWidthLinearLayout(context: Context, attrs: AttributeSet?) : LinearLayout(context, attrs) {

    private val maxWidth = context.resources.getDimensionPixelSize(R.dimen.home_column_width)

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        val width = MeasureSpec.getSize(widthMeasureSpec)
        val bounded = MeasureSpec.getMode(widthMeasureSpec) != MeasureSpec.UNSPECIFIED && width > maxWidth
        val spec = if (bounded) MeasureSpec.makeMeasureSpec(maxWidth, MeasureSpec.EXACTLY) else widthMeasureSpec
        super.onMeasure(spec, heightMeasureSpec)
    }
}
