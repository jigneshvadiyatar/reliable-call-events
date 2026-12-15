import 'dotenv/config';
import app from './app.js'
import prisma from './config/database.js'

const PORT = process.env.PORT || 3000

async function startServer() {
    try {
        await prisma.$connect()

        console.log('PostgreSQL connected successfully')

        app.listen(PORT, () => {
            console.log(`Server running on port ${PORT}`)
        })
    } catch (error) {
        console.error('Server startup failed:', error)
        await prisma.$disconnect()
        process.exit(1)
    }
}

startServer()