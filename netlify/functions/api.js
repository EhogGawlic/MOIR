import express from "express"
import serverless from "serverless-http"
import cors from "cors"
import { MongoClient } from "mongodb"

const app = express()

app.use(
    cors({
        origin: "https://ehoggawlic.github.io",
        methods: ["GET", "POST", "OPTIONS"],
        allowedHeaders: ["Content-Type", "Accept"],
    }),
)
app.use(express.json())

const client = new MongoClient(process.env.MONGODB_URI)
let clientPromise = null

async function getReviewsCollection() {
    if (!clientPromise) {
        clientPromise = client.connect()
    }
    await clientPromise
    return client.db("MOIR").collection("reviews")
}

function stringSimilarity(a, b) {
    a = a.toLowerCase()
    b = b.toLowerCase()

    if (a === b) return 1
    if (!a.length || !b.length) return 0

    const matrix = Array.from({ length: a.length + 1 }, (_, i) => [i])
    for (let j = 0; j <= b.length; j++) matrix[0][j] = j

    for (let i = 1; i <= a.length; i++) {
        for (let j = 1; j <= b.length; j++) {
            const cost = a[i - 1] === b[j - 1] ? 0 : 1
            matrix[i][j] = Math.min(
                matrix[i - 1][j] + 1,
                matrix[i][j - 1] + 1,
                matrix[i - 1][j - 1] + cost,
            )
        }
    }

    const distance = matrix[a.length][b.length]
    return 1 - distance / Math.max(a.length, b.length)
}

async function nearReviews(revs, lat, long, tolerance = 0.0005) {
    const candidates = await revs
        .find({
            lat: { $gte: lat - tolerance, $lte: lat + tolerance },
            lng: { $gte: long - tolerance, $lte: long + tolerance },
        })
        .toArray()

    return candidates.filter((itm) => {
        const d = Math.hypot(lat - itm.lat, long - itm.lng)
        return d < tolerance
    })
}

async function writeReview(name, contents, author, lat, long) {
    const revs = await getReviewsCollection()
    const near = await nearReviews(revs, lat, long)
    const newReview = {
        author,
        content: contents,
        timestamp: Date.now(),
    }

    if (!near.length) {
        await revs.insertOne({
            lat,
            lng: long,
            name,
            reviews: [newReview],
        })
        return true
    }

    let closestV = null
    let closestN = 0.7

    near.forEach((item) => {
        const sim = stringSimilarity(item.name, name)
        if (sim > closestN) {
            closestV = item
            closestN = sim
        }
    })

    if (closestV) {
        await revs.updateOne(
            { _id: closestV._id },
            {
                $push: {
                    reviews: {
                        $each: [newReview],
                        $sort: { timestamp: -1 },
                    },
                },
            },
        )
    } else {
        await revs.insertOne({
            lat,
            lng: long,
            name,
            reviews: [newReview],
        })
    }

    return true
}

app.get("/api/reviews", async (req, res) => {
    try {
        const revs = await getReviewsCollection()
        const reviews = await revs.find({}).toArray()
        res.json(reviews)
    } catch (err) {
        console.error(err)
        res.status(500).json({ code: 500, message: "Failed to load reviews." })
    }
})

app.post("/api/write", async (req, res) => {
    const body = req.body ?? {}

    if (
        typeof body.name !== "string" ||
        !body.name.trim().length ||
        typeof body.contents !== "string" ||
        !body.contents.trim().length
    ) {
        return res.status(400).json({
            code: 400,
            message: "Request does not contain item name or contents.",
        })
    }

    if (
        typeof body.lat !== "number" ||
        Number.isNaN(body.lat) ||
        typeof body.long !== "number" ||
        Number.isNaN(body.long)
    ) {
        return res.status(400).json({
            code: 400,
            message: "Invalid latitude or longitude coordinates.",
        })
    }

    const author =
        typeof body.author === "string" && body.author.trim().length
            ? body.author.trim()
            : "Anonymous"

    try {
        await writeReview(
            body.name.trim(),
            body.contents.trim(),
            author,
            body.lat,
            body.long,
        )
        return res.status(200).json({ code: 200, message: "Success" })
    } catch (err) {
        console.error(err)
        return res
            .status(500)
            .json({ code: 500, message: "Failed to save review." })
    }
})

export const handler = serverless(app)
