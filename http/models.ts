import mongoose from 'mongoose';
mongoose.connect(process.env.MONGO_URI!);

const UserSchema = new mongoose.Schema({
    name: String,
    email: { type: String, unique: true },
    password: String,
    role: String
})

export const ClassSchema = new mongoose.Schema({
    className: String,
    teacherId: {
        type: mongoose.Types.ObjectId,
        ref: "Users"
    },
    studentIds: [{
        type: mongoose.Types.ObjectId,
        ref: "Users"
    }]
}) 

const AttendanceSchema = new mongoose.Schema({
    status: String,
    classId: {
        type: mongoose.Types.ObjectId,
        ref: "Class"
    },
    studentId: {
        type: mongoose.Types.ObjectId,
        ref: "Users"
    }
})

export const UserModel = mongoose.model('Users', UserSchema);
export const ClassModel = mongoose.model('Classes', ClassSchema);
export const AttendanceModel = mongoose.model('Attendances', AttendanceSchema);