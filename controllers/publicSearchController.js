
const pool = require("../config/db");

// GET /publicSearch?q=remote
// Or GET /api/public/search?q=remote

exports.searchPublicProducts = async (req, res) => {
  try {
    let {
      q = "",
      category = "",
      tags = "",
      city = "",
      pincode = "",
      page = "1",
      limit = "30"
    } = req.query;

    q = String(q).trim();
    category = String(category).trim();
    city = String(city).trim();
    pincode = String(pincode).trim();

    // Normalize tags
    const tagList = Array.isArray(tags)
      ? tags
      : String(tags).split(",");

    const normalizedTags = tagList
      .map(tag => String(tag).trim().toLowerCase())
      .filter(Boolean);

    // Require at least one search criterion
    if (
      !q &&
      !category &&
      !normalizedTags.length &&
      !city &&
      !pincode
    ) {
      return res.status(400).json({
        success: false,
        message: "Enter a product name, category, tag or location."
      });
    }

    if (q && q.length < 3) {
      return res.status(400).json({
        success: false,
        message: "Enter at least 3 characters for product search."
      });
    }

    const currentPage = Math.max(1, parseInt(page, 10) || 1);
    const pageSize = Math.min(50, Math.max(1, parseInt(limit, 10) || 30));
    const offset = (currentPage - 1) * pageSize;

    // Escape LIKE wildcard characters
    const escapedQuery = q.replace(/[\\%_]/g, "\\$&");
    const searchPattern = q ? `%${escapedQuery}%` : null;

    const sql = `
      SELECT
        p.id AS product_id,
        p.code,
        p.name,
        p.brand,
        p.description,
        p.category,
        p.tags,
        COALESCE(p.public_price, p.price) AS display_price,
        p.image_url,

        s.id AS shop_id,
        s.shop_code,
        s.shop_name,
        s.address,
        s.city,
        s.pincode,
        s.contact_phone,
        s.whatsapp_number,

        CASE
          WHEN p.quantity > 0 THEN 'IN_STOCK'
          ELSE 'OUT_OF_STOCK'
        END AS availability,

        (
          CASE
            WHEN $1::text IS NULL THEN 0
            WHEN lower(p.name) = lower($1) THEN 10
            ELSE 0
          END
          +
          CASE
            WHEN $1::text IS NULL THEN 0
            ELSE similarity(p.name, $1) * 2
          END
          +
          COALESCE(
            ts_rank(
              p.search_vector,
              websearch_to_tsquery('english', COALESCE($1, ''))
            ), 0
          ) * 3
          +
          CASE
            WHEN $2::text IS NOT NULL
              AND lower(p.category) = lower($2)
            THEN 5
            ELSE 0
          END
        ) AS relevance_score

      FROM product p

      INNER JOIN shops s
        ON s.shop_code = p.shop_code

      WHERE
        p.is_public = TRUE
        AND s.is_public_listed = TRUE

        AND (
          $1::text IS NULL
          OR p.search_vector @@ websearch_to_tsquery(
            'english',
            COALESCE($1, '')
          )
          OR p.name % $1
          OR p.name ILIKE $6 ESCAPE E'\\\\'
          OR COALESCE(p.brand, '') ILIKE $6 ESCAPE E'\\\\'
          OR COALESCE(p.code, '') ILIKE $6 ESCAPE E'\\\\'
          OR EXISTS (
            SELECT 1
            FROM unnest(COALESCE(p.tags, ARRAY[]::text[])) AS tag
            WHERE tag ILIKE $6 ESCAPE E'\\\\'
          )
        )

        AND (
          $2::text IS NULL
          OR lower(p.category) = lower($2)
        )

        AND (
          $3::text[] IS NULL
          OR p.tags && $3::text[]
        )

        AND (
          $4::text IS NULL
          OR s.city ILIKE $4
        )

        AND (
          $5::text IS NULL
          OR s.pincode = $5
        )

      ORDER BY
        relevance_score DESC,
        (p.quantity > 0) DESC,
        p.name ASC

      LIMIT $7 OFFSET $8;
    `;

    const values = [
      q || null,
      category || null,
      normalizedTags.length ? normalizedTags : null,
      city ? `%${city}%` : null,
      pincode || null,
      searchPattern,
      pageSize,
      offset
    ];

    const { rows } = await pool.query(sql, values);

    return res.status(200).json({
      success: true,
      message: "Public products fetched successfully",
      filters: {
        q,
        category,
        tags: normalizedTags,
        city,
        pincode
      },
      pagination: {
        page: currentPage,
        limit: pageSize,
        returned: rows.length,
        hasMore: rows.length === pageSize
      },
      data: rows
    });

  } catch (error) {
    console.error("PUBLIC PRODUCT SEARCH ERROR:", error);

    return res.status(500).json({
      success: false,
      message: "Unable to search products.",
      error: process.env.NODE_ENV === "development"
        ? error.message
        : undefined
    });
  }
};
